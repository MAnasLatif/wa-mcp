import { describe, expect, it, vi } from "vitest";
import { AccountError } from "../accounts/errors.js";
import {
  APPROVAL_LIFETIME_MS,
  APPROVAL_TOKEN_PATTERN,
  ApprovalStore,
  ATTEMPT_WINDOW_MS,
  ATTEMPTS_PER_REQUEST,
  ATTEMPTS_PER_WINDOW,
  OwnerPassword,
} from "./approval-store.js";

const PASSWORD = "correct horse battery";
const SUMMARY = {
  title: "Delete a message",
  account: "Personal",
  details: [["Chat", "1@c.us"]] as const,
};

function store(now?: () => number) {
  return new ApprovalStore(new OwnerPassword(PASSWORD, now), now);
}

describe("OwnerPassword", () => {
  it("accepts only the owner's password, in any Unicode form", () => {
    const password = new OwnerPassword("café password");

    expect(password.matches("café password")).toBe(true);
    expect(password.matches("café password")).toBe(true);
    expect(password.matches("cafe password")).toBe(false);
    expect(password.matches("")).toBe(false);
  });
});

describe("ApprovalStore", () => {
  it("creates a request with an ID for the client and a secret token for the page", () => {
    const { id, token, expiresAt } = store(() => 0).create(SUMMARY, async () => ({}));

    expect(id).toMatch(/^apr_[0-9a-f]{16}$/);
    expect(token).toMatch(APPROVAL_TOKEN_PATTERN);
    expect(expiresAt.getTime()).toBe(APPROVAL_LIFETIME_MS);
  });

  it("runs the action once, after the right password, and keeps the result", async () => {
    const approvals = store();
    const run = vi.fn(async () => ({ status: "deleted" }));
    const { id, token } = approvals.create(SUMMARY, run);

    expect(await approvals.approve(token, PASSWORD)).toEqual({
      kind: "done",
      result: { status: "deleted" },
    });
    expect(await approvals.approve(token, PASSWORD)).toEqual({
      kind: "not_waiting",
      state: "done",
    });
    expect(run).toHaveBeenCalledOnce();
    expect(approvals.status(id)).toMatchObject({ state: "done", result: { status: "deleted" } });
  });

  it("starts the action only once when two approvals arrive together", async () => {
    const approvals = store();
    const run = vi.fn(async () => ({ status: "sent" }));
    const { token } = approvals.create(SUMMARY, run);

    const outcomes = await Promise.all([
      approvals.approve(token, PASSWORD),
      approvals.approve(token, PASSWORD),
    ]);

    expect(run).toHaveBeenCalledOnce();
    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(["done", "not_waiting"]);
  });

  it("counts wrong passwords and locks the request after five", async () => {
    const approvals = store();
    const run = vi.fn(async () => ({}));
    const { id, token } = approvals.create(SUMMARY, run);

    for (let left = ATTEMPTS_PER_REQUEST - 1; left > 0; left -= 1) {
      expect(await approvals.approve(token, "wrong")).toEqual({
        kind: "wrong_password",
        attemptsLeft: left,
      });
    }
    expect(await approvals.approve(token, "wrong")).toEqual({
      kind: "not_waiting",
      state: "locked",
    });
    expect(await approvals.approve(token, PASSWORD)).toEqual({
      kind: "not_waiting",
      state: "locked",
    });
    expect(run).not.toHaveBeenCalled();
    expect(approvals.status(id)?.state).toBe("locked");
  });

  it("locks every approval after twenty wrong passwords in fifteen minutes", async () => {
    let now = 0;
    const approvals = store(() => now);
    for (let index = 0; index < ATTEMPTS_PER_WINDOW / 2; index += 1) {
      const { token } = approvals.create(SUMMARY, async () => ({}));
      await approvals.approve(token, "wrong");
      await approvals.approve(token, "wrong");
    }
    const { token } = approvals.create(SUMMARY, async () => ({ status: "done" }));

    expect(await approvals.approve(token, PASSWORD)).toEqual({
      kind: "not_waiting",
      state: "locked",
    });

    now += ATTEMPT_WINDOW_MS;
    const later = approvals.create(SUMMARY, async () => ({ status: "done" }));
    expect((await approvals.approve(later.token, PASSWORD)).kind).toBe("done");
  });

  it("expires a request that waited too long", async () => {
    let now = 0;
    const approvals = store(() => now);
    const run = vi.fn(async () => ({}));
    const { id, token } = approvals.create(SUMMARY, run);

    now = APPROVAL_LIFETIME_MS;

    expect(approvals.status(id)?.state).toBe("expired");
    expect(await approvals.approve(token, PASSWORD)).toEqual({
      kind: "not_waiting",
      state: "expired",
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("declines only a waiting request", async () => {
    const approvals = store();
    const { id, token } = approvals.create(SUMMARY, async () => ({}));

    expect(approvals.decline(token)).toBe("declined");
    expect(approvals.status(id)?.state).toBe("declined");
    expect(approvals.decline("x".repeat(43))).toBeUndefined();
  });

  it("shows a caller's error, and hides any other", async () => {
    const approvals = store();
    const known = approvals.create(SUMMARY, async () => {
      throw new AccountError("This message has no file.");
    });
    const unknown = approvals.create(SUMMARY, async () => {
      throw new TypeError("Cannot read properties of undefined (reading 'secret')");
    });

    expect(await approvals.approve(known.token, PASSWORD)).toEqual({
      kind: "failed",
      result: { error: "This message has no file." },
    });
    expect(await approvals.approve(unknown.token, PASSWORD)).toEqual({
      kind: "failed",
      result: { error: "The action failed. Check WhatsApp before asking for it again." },
    });
  });

  it("is unavailable without an owner password, and for unknown tokens", async () => {
    const off = new ApprovalStore(undefined);
    const { token } = off.create(SUMMARY, async () => ({}));

    expect(off.isAvailable).toBe(false);
    expect(await off.approve(token, PASSWORD)).toEqual({ kind: "unavailable" });
    expect(await store().approve("not a token", PASSWORD)).toEqual({ kind: "unavailable" });
    expect(store().view("x".repeat(43))).toBeUndefined();
    expect(store().status("apr_0000000000000000")).toBeUndefined();
  });

  it("keeps at most two hundred requests", () => {
    const approvals = store();
    const first = approvals.create(SUMMARY, async () => ({}));
    for (let index = 0; index < 200; index += 1) {
      approvals.create(SUMMARY, async () => ({}));
    }

    expect(approvals.status(first.id)).toBeUndefined();
  });
});
