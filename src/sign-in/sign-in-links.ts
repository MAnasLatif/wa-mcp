import { randomBytes } from "node:crypto";

/** How long a sign-in link works. WhatsApp stops offering codes after a few minutes anyway. */
export const SIGN_IN_LINK_LIFETIME_MS = 10 * 60 * 1000;

/** Old links are dropped first when there are more, so that the memory stays bounded. */
const MAX_LINKS = 100;

/** A token of 32 random bytes in base64url: 43 characters. */
export const SIGN_IN_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

interface Entry {
  readonly accountId: string;
  readonly expiresAt: number;
}

/**
 * Short-lived, unguessable links to the sign-in page of one account. A link names nothing about
 * the account, and stops working when it expires or when the account is signed in.
 */
export class SignInLinks {
  readonly #entries = new Map<string, Entry>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Returns the account's valid link, or a new one, so that asking again gives the same page. */
  linkFor(accountId: string): { readonly token: string; readonly expiresAt: Date } {
    this.#dropExpired();
    for (const [token, entry] of this.#entries) {
      if (entry.accountId === accountId) {
        return { token, expiresAt: new Date(entry.expiresAt) };
      }
    }
    while (this.#entries.size >= MAX_LINKS) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.#entries.delete(oldest);
    }
    const token = randomBytes(32).toString("base64url");
    const expiresAt = this.#now() + SIGN_IN_LINK_LIFETIME_MS;
    this.#entries.set(token, { accountId, expiresAt });
    return { token, expiresAt: new Date(expiresAt) };
  }

  /** Returns the account and expiry of a valid link, or undefined for an unknown or expired one. */
  resolve(token: string): { readonly accountId: string; readonly expiresAt: Date } | undefined {
    const entry = this.#entries.get(token);
    if (entry === undefined) {
      return undefined;
    }
    if (entry.expiresAt <= this.#now()) {
      this.#entries.delete(token);
      return undefined;
    }
    return { accountId: entry.accountId, expiresAt: new Date(entry.expiresAt) };
  }

  /** Makes the link stop working, after the sign-in. */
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
