import { randomBytes } from "node:crypto";

/** How long a setup link works. Filling in the page and copying the secret takes a while. */
export const SETUP_LINK_LIFETIME_MS = 30 * 60 * 1000;

/** Wrong passwords on one link, after which the link stops working. */
export const ATTEMPTS_PER_LINK = 5;

/** Old links are dropped first when there are more, so that the memory stays bounded. */
const MAX_LINKS = 100;

/** A token of 32 random bytes in base64url: 43 characters. */
export const SETUP_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface SetupTarget {
  readonly accountId: string;
  /** The webhook to change, or undefined to add a new one. */
  readonly webhookId: string | undefined;
  readonly expiresAt: Date;
}

interface Entry {
  readonly accountId: string;
  readonly webhookId: string | undefined;
  readonly expiresAt: number;
  attempts: number;
}

/**
 * One-time links to the page on which the owner adds or changes a webhook. A link names nothing
 * about the account, and stops working when it expires, after it was used, or after too many
 * wrong passwords.
 */
export class SetupLinks {
  readonly #entries = new Map<string, Entry>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  create(
    accountId: string,
    webhookId: string | undefined,
  ): { readonly token: string; readonly expiresAt: Date } {
    this.#dropExpired();
    while (this.#entries.size >= MAX_LINKS) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.#entries.delete(oldest);
    }
    const token = randomBytes(32).toString("base64url");
    const expiresAt = this.#now() + SETUP_LINK_LIFETIME_MS;
    this.#entries.set(token, { accountId, webhookId, expiresAt, attempts: 0 });
    return { token, expiresAt: new Date(expiresAt) };
  }

  /** The target of a valid link, or undefined for an unknown, used or expired one. */
  resolve(token: string): SetupTarget | undefined {
    if (!SETUP_TOKEN_PATTERN.test(token)) {
      return undefined;
    }
    const entry = this.#entries.get(token);
    if (entry === undefined) {
      return undefined;
    }
    if (entry.expiresAt <= this.#now()) {
      this.#entries.delete(token);
      return undefined;
    }
    return {
      accountId: entry.accountId,
      webhookId: entry.webhookId,
      expiresAt: new Date(entry.expiresAt),
    };
  }

  /** Counts a wrong password, and returns how many are left before the link stops working. */
  countWrongPassword(token: string): number {
    const entry = this.#entries.get(token);
    if (entry === undefined) {
      return 0;
    }
    entry.attempts += 1;
    const left = ATTEMPTS_PER_LINK - entry.attempts;
    if (left <= 0) {
      this.#entries.delete(token);
    }
    return Math.max(left, 0);
  }

  /** Makes the link stop working, after it was used. */
  revoke(token: string): void {
    this.#entries.delete(token);
  }

  get size(): number {
    return this.#entries.size;
  }

  #dropExpired(): void {
    const now = this.#now();
    for (const [token, entry] of this.#entries) {
      if (entry.expiresAt <= now) {
        this.#entries.delete(token);
      }
    }
  }
}
