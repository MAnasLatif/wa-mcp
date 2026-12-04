import { describe, expect, it, vi } from "vitest";
import { AccountError } from "../accounts/errors.js";
import {
  APPROVAL_LIFETIME_MS,
  APPROVAL_TOKEN_PATTERN,
  ApprovalStore,
  ATTEMPTS_PER_LOCK,
  ATTEMPTS_PER_REQUEST,
  FIRST_LOCK_MS,
  FORGET_AFTER_MS,
  LONGEST_LOCK_MS,
  lockMs,
  OwnerPassword,
  SCRYPT_COST,
} from "./approval-store.js";

const PASSWORD = "correct horse battery";

/**
 * Tests that count dozens of wrong passwords use a cheaper scrypt, so that they measure the
 * schedule of waits and not the speed of the processor (#99). One test keeps the real cost.
 */
const FAST_COST = 1_024;
const SUMMARY = {
  title: "Delete a message",
  account: "Personal",
  details: [["Chat", "1@c.us"]] as const,
};

function store(now?: () => number) {
  return new ApprovalStore(new OwnerPassword(PASSWORD, now, FAST_COST), now);
}

describe("OwnerPassword", () => {
  const wrong = (password: OwnerPassword, times: number) => {
    for (let index = 0; index < times; index += 1) {
      password.check("wrong");
    }
  };

  it("waits twice as long after each five wrong passwords, up to a day", () => {
    let now = 0;
    const password = new OwnerPassword(PASSWORD, () => now, FAST_COST);
    const waits: number[] = [];
    for (let lock = 0; lock < 9; lock += 1) {
      wrong(password, ATTEMPTS_PER_LOCK);
      const until = password.lockedUntil?.getTime() ?? now;
      waits.push((until - now) / 60_000);
      expect(password.check(PASSWORD)).toBe("locked");
      now = until;
    }

    expect(waits).toEqual([15, 30, 60, 120, 240, 480, 960, 1440, 1440]);
    expect(LONGEST_LOCK_MS).toBe(1440 * 60_000);
    expect(password.check(PASSWORD)).toBe("match");
  });

  it("does not reset the wait with the right password, only after a week without a wrong one", () => {
    let now = 0;
    const password = new OwnerPassword(PASSWORD, () => now, FAST_COST);
    wrong(password, ATTEMPTS_PER_LOCK);
    now += FIRST_LOCK_MS;
    expect(password.check(PASSWORD)).toBe("match");
    wrong(password, ATTEMPTS_PER_LOCK);
    expect((password.lockedUntil?.getTime() ?? 0) - now).toBe(2 * FIRST_LOCK_MS);

    now += FORGET_AFTER_MS + 2 * FIRST_LOCK_MS;
    wrong(password, ATTEMPTS_PER_LOCK);
    expect((password.lockedUntil?.getTime() ?? 0) - now).toBe(FIRST_LOCK_MS);
  });

  // A password may have four digits. Guessing all of them as fast as the limit allows, without
  // pause, must take years. Each check takes scrypt, so the schedule is counted here instead.
  it("makes trying every password of four digits take years", () => {
    let waited = 0;
    for (
      let tried = 0, locks = 0;
      tried + ATTEMPTS_PER_LOCK <= 10_000;
      tried += ATTEMPTS_PER_LOCK
    ) {
      waited += lockMs(locks);
      locks += 1;
    }

    expect(waited / (365 * 24 * 60 * 60 * 1000)).toBeGreaterThan(5);
  });

  it("accepts only the owner's password, in any Unicode form", () => {
    expect(SCRYPT_COST).toBe(16_384);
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
        credential: "password",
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

  it("locks every approval after five wrong passwords, and keeps the request waiting", async () => {
    let now = 0;
    const approvals = store(() => now);
    for (let index = 0; index < ATTEMPTS_PER_LOCK; index += 1) {
      const { token } = approvals.create(SUMMARY, async () => ({}));
      await approvals.approve(token, "wrong");
    }
    const { id, token } = approvals.create(SUMMARY, async () => ({ status: "done" }));

    expect(await approvals.approve(token, PASSWORD)).toEqual({
      kind: "locked",
      until: new Date(FIRST_LOCK_MS),
    });
    expect(approvals.status(id)?.state).toBe("waiting_for_owner");
    now += FIRST_LOCK_MS;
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
