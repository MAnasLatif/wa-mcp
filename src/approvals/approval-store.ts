import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { AccountError } from "../accounts/errors.js";

/** How long the owner has to approve. */
export const APPROVAL_LIFETIME_MS = 10 * 60 * 1000;

/** Wrong passwords that lock one request. */
export const ATTEMPTS_PER_REQUEST = 5;

/** Wrong passwords across all requests that lock every approval for a while. */
export const ATTEMPTS_PER_WINDOW = 20;
export const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;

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
  | { readonly kind: "wrong_password"; readonly attemptsLeft: number }
  | { readonly kind: "not_waiting"; readonly state: ApprovalState }
  | { readonly kind: "unavailable" };

export type PasswordCheck = "match" | "wrong" | "locked";

/**
 * Compares a password with the owner's, without revealing anything through its timing. Too many
 * wrong passwords on any page lock every use of the password until the window passes.
 */
export class OwnerPassword {
  readonly #salt = randomBytes(16);
  readonly #hash: Buffer;
  readonly #now: () => number;
  #failures: number[] = [];

  constructor(password: string, now: () => number = Date.now) {
    this.#hash = this.#derive(password);
    this.#now = now;
  }

  matches(candidate: string): boolean {
    return timingSafeEqual(this.#derive(candidate), this.#hash);
  }

  /** Checks a password that someone typed, and counts it when it is wrong. */
  check(candidate: string): PasswordCheck {
    if (this.isLockedOut()) {
      return "locked";
    }
    if (this.matches(candidate)) {
      return "match";
    }
    this.#failures.push(this.#now());
    return "wrong";
  }

  isLockedOut(): boolean {
    const since = this.#now() - ATTEMPT_WINDOW_MS;
    this.#failures = this.#failures.filter((at) => at > since);
    return this.#failures.length >= ATTEMPTS_PER_WINDOW;
  }

  #derive(value: string): Buffer {
    return scryptSync(value.normalize("NFC"), this.#salt, 32);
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
    const request = this.#requestFor(token);
    if (request === undefined || this.#password === undefined) {
      return { kind: "unavailable" };
    }
    if (request.state !== "waiting_for_owner") {
      return { kind: "not_waiting", state: request.state };
    }
    const check = this.#password.check(password);
    if (check === "locked") {
      return { kind: "not_waiting", state: "locked" };
    }
    if (check === "wrong") {
      request.attempts += 1;
      if (request.attempts >= ATTEMPTS_PER_REQUEST) {
        request.state = "locked";
        return { kind: "not_waiting", state: "locked" };
      }
      return { kind: "wrong_password", attemptsLeft: ATTEMPTS_PER_REQUEST - request.attempts };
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
