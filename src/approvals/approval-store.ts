import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { AccountError } from "../accounts/errors.js";

/** How long the owner has to approve. */
export const APPROVAL_LIFETIME_MS = 10 * 60 * 1000;

/** Wrong passwords that lock one request. */
export const ATTEMPTS_PER_REQUEST = 5;

/** After this many wrong passwords on any page, all are refused for a while. */
export const ATTEMPTS_PER_LOCK = 5;

/** The first wait. Each further one is twice as long, up to the longest. */
export const FIRST_LOCK_MS = 15 * 60 * 1000;
export const LONGEST_LOCK_MS = 24 * 60 * 60 * 1000;

/** How long the given lock lasts, counted from 0. */
export function lockMs(locks: number): number {
  return Math.min(FIRST_LOCK_MS * 2 ** locks, LONGEST_LOCK_MS);
}

/** Wrong passwords are forgotten after this long without any, and not by a right one. */
export const FORGET_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** Old requests are dropped first when there are more, so that the memory stays bounded. */
const MAX_REQUESTS = 200;

/** A token of 32 random bytes in base64url: 43 characters. */
export const APPROVAL_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** What the owner sees before approving. Every value is shown exactly, as text. */
export interface ApprovalSummary {
  readonly title: string;
  readonly account: string;
  readonly details: ReadonlyArray<readonly [label: string, value: string]>;
}

export type ApprovalResult = Readonly<Record<string, unknown>>;

export type ApprovalState =
  | "waiting_for_owner"
  | "running"
  | "done"
  | "failed"
  | "declined"
  | "expired"
  | "locked";

export interface ApprovalStatus {
  readonly id: string;
  readonly state: ApprovalState;
  readonly title: string;
  readonly expiresAt: string;
  readonly result?: ApprovalResult;
}

interface Request {
  readonly id: string;
  readonly token: string;
  readonly summary: ApprovalSummary;
  readonly createdAt: number;
  readonly run: () => Promise<ApprovalResult>;
  state: ApprovalState;
  attempts: number;
  result?: ApprovalResult;
}

export type ApproveOutcome =
  | { readonly kind: "done" | "failed"; readonly result: ApprovalResult }
  | {
      readonly kind: "wrong_password";
      readonly attemptsLeft: number;
      readonly credential: "PIN" | "password";
    }
  /** Nothing was checked, such as a PIN that was not sent yet; not counted. */
  | { readonly kind: "problem"; readonly message: string }
  | { readonly kind: "not_waiting"; readonly state: ApprovalState }
  /** Too many wrong passwords anywhere. The request still waits, and works again later. */
  | { readonly kind: "locked"; readonly until: Date }
  | { readonly kind: "unavailable" };

export type PasswordCheck = "match" | "wrong" | "locked";

/** How a page confirmed the owner: by a PIN from WhatsApp or by the owner password. */
export type Verification =
  | { readonly kind: "ok" }
  | { readonly kind: "wrong"; readonly credential: "PIN" | "password" }
  | { readonly kind: "locked"; readonly until: Date }
  | { readonly kind: "problem"; readonly message: string };

/** The work factor of scrypt for the owner password, as Node.js uses by default. */
export const SCRYPT_COST = 16_384;

/**
 * Compares a password with the owner's, without revealing anything through its timing.
 *
 * A password may have only four characters, and the consent page is public, so the wait after
 * wrong ones doubles. All 10,000 passwords of four digits then take years instead of days. A
 * right password does not reset the wait: otherwise whoever guesses would gain new tries each
 * time the owner approves something. The counts live in memory, so a restart ends a lock.
 */
export class OwnerPassword {
  readonly #salt = randomBytes(16);
  readonly #hash: Buffer;
  readonly #now: () => number;
  readonly #cost: number;
  #failures = 0;
  #locks = 0;
  #lastFailureAt = 0;
  #lockedUntil = 0;

  /**
   * @param cost the work factor of scrypt. Only tests that count many wrong passwords lower
   *   it, so that they measure the schedule and not the speed of the processor.
   */
  constructor(password: string, now: () => number = Date.now, cost: number = SCRYPT_COST) {
    this.#cost = cost;
    this.#hash = this.#derive(password);
    this.#now = now;
  }

  matches(candidate: string): boolean {
    return timingSafeEqual(this.#derive(candidate), this.#hash);
  }

  /** Checks a password that someone typed, and counts it when it is wrong. */
  check(candidate: string): PasswordCheck {
    if (this.lockedUntil !== undefined) {
      return "locked";
    }
    if (this.matches(candidate)) {
      return "match";
    }
    const now = this.#now();
    if (now - this.#lastFailureAt > FORGET_AFTER_MS) {
      this.#failures = 0;
      this.#locks = 0;
    }
    this.#lastFailureAt = now;
    this.#failures += 1;
    if (this.#failures >= ATTEMPTS_PER_LOCK) {
      this.#failures = 0;
      this.#lockedUntil = now + lockMs(this.#locks);
      this.#locks += 1;
    }
    return "wrong";
  }

  /** When passwords are accepted again, or undefined while they are. */
  get lockedUntil(): Date | undefined {
    return this.#now() < this.#lockedUntil ? new Date(this.#lockedUntil) : undefined;
  }

  #derive(value: string): Buffer {
    return scryptSync(value.normalize("NFC"), this.#salt, 32, { N: this.#cost });
  }
}

/**
 * Actions that wait for the owner. A request stores the exact action, so the action that runs
 * is the one the owner saw, and it runs at most once. The client gets only an ID and a link,
 * and the link needs the owner's password.
 */
export class ApprovalStore {
  readonly #requests = new Map<string, Request>();
  readonly #byToken = new Map<string, string>();
  readonly #password: OwnerPassword | undefined;
  readonly #now: () => number;
  constructor(password: OwnerPassword | undefined, now: () => number = Date.now) {
    this.#password = password;
    this.#now = now;
  }

  /** Whether the owner set a password, without which nothing can be approved. */
  get isAvailable(): boolean {
    return this.#password !== undefined;
  }

  create(
    summary: ApprovalSummary,
    run: () => Promise<ApprovalResult>,
  ): { readonly id: string; readonly token: string; readonly expiresAt: Date } {
    while (this.#requests.size >= MAX_REQUESTS) {
      const oldest = this.#requests.values().next().value;
      if (oldest === undefined) {
        break;
      }
      this.#forget(oldest);
    }
    const request: Request = {
      id: `apr_${randomBytes(8).toString("hex")}`,
      token: randomBytes(32).toString("base64url"),
      summary,
      createdAt: this.#now(),
      run,
      state: "waiting_for_owner",
      attempts: 0,
    };
    this.#requests.set(request.id, request);
    this.#byToken.set(request.token, request.id);
    return { id: request.id, token: request.token, expiresAt: this.#expiry(request) };
  }

  status(id: string): ApprovalStatus | undefined {
    const request = this.#requests.get(id);
    return request === undefined ? undefined : this.#statusOf(request);
  }

  /** The summary that the page shows, for a token that still names a request. */
  view(token: string): (ApprovalStatus & { readonly summary: ApprovalSummary }) | undefined {
    const request = this.#requestFor(token);
    return request === undefined
      ? undefined
      : { ...this.#statusOf(request), summary: request.summary };
  }

  decline(token: string): ApprovalState | undefined {
    const request = this.#requestFor(token);
    if (request?.state === "waiting_for_owner") {
      request.state = "declined";
    }
    return request?.state;
  }

  /** Runs the action when the password is right, at most once. */
  async approve(token: string, password: string): Promise<ApproveOutcome> {
    const owner = this.#password;
    return this.approveVerified(token, (): Verification => {
      const check = owner?.check(password);
      const until = owner?.lockedUntil;
      if (check === "match") {
        return { kind: "ok" };
      }
      return check === "locked" && until !== undefined
        ? { kind: "locked", until }
        : { kind: "wrong", credential: "password" };
    });
  }

  /**
   * Runs the action when the page confirmed the owner, at most once. The check runs only for a
   * request that still waits, so that a PIN is not used up for nothing.
   */
  async approveVerified(token: string, verify: () => Verification): Promise<ApproveOutcome> {
    const request = this.#requestFor(token);
    if (request === undefined || this.#password === undefined) {
      return { kind: "unavailable" };
    }
    if (request.state !== "waiting_for_owner") {
      return { kind: "not_waiting", state: request.state };
    }
    const verified = verify();
    if (verified.kind === "locked") {
      return { kind: "locked", until: verified.until };
    }
    if (verified.kind === "problem") {
      return verified;
    }
    if (verified.kind === "wrong") {
      request.attempts += 1;
      if (request.attempts >= ATTEMPTS_PER_REQUEST) {
        request.state = "locked";
        return { kind: "not_waiting", state: "locked" };
      }
      return {
        kind: "wrong_password",
        attemptsLeft: ATTEMPTS_PER_REQUEST - request.attempts,
        credential: verified.credential,
      };
    }
    // Set before running, so that a second approval while it runs cannot start it again.
    request.state = "running";
    try {
      request.result = await request.run();
      request.state = "done";
      return { kind: "done", result: request.result };
    } catch (error) {
      request.result = {
        // Only messages written for the caller are shown.
        error:
          error instanceof AccountError
            ? error.message
            : "The action failed. Check WhatsApp before asking for it again.",
      };
      request.state = "failed";
      return { kind: "failed", result: request.result };
    }
  }

  #requestFor(token: string): Request | undefined {
    if (!APPROVAL_TOKEN_PATTERN.test(token)) {
      return undefined;
    }
    const request = this.#requests.get(this.#byToken.get(token) ?? "");
    if (request !== undefined) {
      this.#statusOf(request);
    }
    return request;
  }

  #statusOf(request: Request): ApprovalStatus {
    if (request.state === "waiting_for_owner" && this.#now() >= this.#expiry(request).getTime()) {
      request.state = "expired";
    }
    return {
      id: request.id,
      state: request.state,
      title: request.summary.title,
      expiresAt: this.#expiry(request).toISOString(),
      ...(request.result === undefined ? {} : { result: request.result }),
    };
  }

  #expiry(request: Request): Date {
    return new Date(request.createdAt + APPROVAL_LIFETIME_MS);
  }

  #forget(request: Request): void {
    this.#requests.delete(request.id);
    this.#byToken.delete(request.token);
  }
}
