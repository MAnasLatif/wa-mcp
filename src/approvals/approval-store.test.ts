import { describe, expect, it, vi } from "vitest";
import { AccountError } from "../accounts/errors.js";
import {
  APPROVAL_LIFETIME_MS,
  APPROVAL_TOKEN_PATTERN,
  ApprovalStore,
  ATTEMPTS_PER_REQUEST,
} from "./approval-store.js";

const SUMMARY = {
  title: "Delete a message",
  account: "Personal",
  details: [["Chat", "1@c.us"]] as const,
};

function store(now?: () => number) {
  return new ApprovalStore(now);
}

describe("ApprovalStore", () => {
  it("creates a request with an ID for the client and a secret token for the page", () => {
    const { id, token, expiresAt } = store(() => 0).create(SUMMARY, async () => ({}));

    expect(id).toMatch(/^apr_[0-9a-f]{16}$/);
    expect(token).toMatch(APPROVAL_TOKEN_PATTERN);
    expect(expiresAt.getTime()).toBe(APPROVAL_LIFETIME_MS);
  });

  it("runs the approved action once, and keeps the result", async () => {
    const approvals = store();
    const run = vi.fn(async () => ({ status: "deleted" }));
    const { id, token } = approvals.create(SUMMARY, run);

    expect(await approvals.approve(token)).toEqual({
      kind: "done",
      result: { status: "deleted" },
    });
    expect(await approvals.approve(token)).toEqual({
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

    const outcomes = await Promise.all([approvals.approve(token), approvals.approve(token)]);

    expect(run).toHaveBeenCalledOnce();
    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(["done", "not_waiting"]);
  });

  it("counts wrong PINs and locks the request after five", async () => {
    const approvals = store();
    const run = vi.fn(async () => ({}));
    const { id, token } = approvals.create(SUMMARY, run);

    for (let left = ATTEMPTS_PER_REQUEST - 1; left > 0; left -= 1) {
      expect(approvals.countWrongPin(token)).toBe(left);
    }
    expect(approvals.countWrongPin(token)).toBe(0);
    expect(approvals.countWrongPin(token)).toBe(0);
    expect(await approvals.approve(token)).toEqual({ kind: "not_waiting", state: "locked" });
    expect(run).not.toHaveBeenCalled();
    expect(approvals.status(id)?.state).toBe("locked");
    expect(approvals.countWrongPin("x".repeat(43))).toBe(0);
  });

  it("expires a request that waited too long", async () => {
    let now = 0;
    const approvals = store(() => now);
    const run = vi.fn(async () => ({}));
    const { id, token } = approvals.create(SUMMARY, run);

    now = APPROVAL_LIFETIME_MS;

    expect(approvals.status(id)?.state).toBe("expired");
    expect(await approvals.approve(token)).toEqual({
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

    expect(await approvals.approve(known.token)).toEqual({
      kind: "failed",
      result: { error: "This message has no file." },
    });
    expect(await approvals.approve(unknown.token)).toEqual({
      kind: "failed",
      result: { error: "The action failed. Check WhatsApp before asking for it again." },
    });
  });

  it("knows nothing of an unknown token", async () => {
    expect(await store().approve("not a token")).toEqual({ kind: "unknown" });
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
