import { randomBytes } from "node:crypto";

/** How long a download link works. */
export const LINK_LIFETIME_MS = 15 * 60 * 1000;

/** Old links are dropped first when there are more, so that the memory stays bounded. */
const MAX_LINKS = 1_000;

export interface MediaLinkTarget {
  readonly accountId: string;
  readonly messageId: string;
}

interface Entry extends MediaLinkTarget {
  readonly expiresAt: number;
}

/** A token of 32 random bytes in base64url: 43 characters. */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Short-lived, unguessable links to the file of one message of one account. A link names
 * nothing about the account or the message, and works only until it expires.
 */
export class MediaLinks {
  readonly #entries = new Map<string, Entry>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  create(target: MediaLinkTarget): { readonly token: string; readonly expiresAt: Date } {
    this.#dropExpired();
    while (this.#entries.size >= MAX_LINKS) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.#entries.delete(oldest);
    }
    const token = randomBytes(32).toString("base64url");
    const expiresAt = this.#now() + LINK_LIFETIME_MS;
    this.#entries.set(token, { ...target, expiresAt });
    return { token, expiresAt: new Date(expiresAt) };
  }

  /** Returns the target of a valid link, or undefined for an unknown or expired one. */
  resolve(token: string): MediaLinkTarget | undefined {
    const entry = this.#entries.get(token);
    if (entry === undefined) {
      return undefined;
    }
    if (entry.expiresAt <= this.#now()) {
      this.#entries.delete(token);
      return undefined;
    }
    return { accountId: entry.accountId, messageId: entry.messageId };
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
