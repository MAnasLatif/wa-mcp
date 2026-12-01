import { createHash } from "node:crypto";
import { AccountError } from "../accounts/errors.js";

/** An identical send within this time is refused, unless the caller says it is meant. */
export const REPEAT_WINDOW_MS = 10 * 60 * 1000;

/** Old entries are dropped first when there are more, so that the memory stays bounded. */
const MAX_ENTRIES = 1_000;

export type SendStatus = "sending" | "sent" | "unknown";

interface Entry {
  readonly at: number;
  status: SendStatus;
}

/** Identifies what is sent, without keeping the content itself. */
export function sendKey(parts: readonly (string | Buffer | undefined)[]): string {
  const hash = createHash("sha256");
  for (const part of parts) {
    // A separator per part keeps "ab"+"c" apart from "a"+"bc".
    hash.update(part === undefined ? "-" : `${Buffer.byteLength(part)}:`);
    if (part !== undefined) {
      hash.update(part);
    }
  }
  return hash.digest("hex");
}

/**
 * Records every send before it reaches WhatsApp, so that a client that repeats a call, for
 * example after a lost connection, cannot send the same message twice by accident.
 */
export class SendJournal {
  readonly #entries = new Map<string, Entry>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /**
   * Records a send that is about to start.
   *
   * @throws {AccountError} when the same send happened recently and `allowRepeat` is false
   */
  begin(key: string, allowRepeat: boolean): void {
    this.#dropOld();
    const previous = this.#entries.get(key);
    if (previous !== undefined && !allowRepeat) {
      const when = new Date(previous.at).toISOString();
      throw new AccountError(
        previous.status === "unknown"
          ? `The same message was sent at ${when}, and WhatsApp did not confirm it. Read the chat first. Only if it is not there, send it again with allow_repeat set to true.`
          : `The same message was already sent at ${when}. To send it again on purpose, set allow_repeat to true.`,
      );
    }
    this.#entries.delete(key);
    while (this.#entries.size >= MAX_ENTRIES) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.#entries.delete(oldest);
    }
    this.#entries.set(key, { at: this.#now(), status: "sending" });
  }

  finish(key: string, status: Exclude<SendStatus, "sending">): void {
    const entry = this.#entries.get(key);
    if (entry !== undefined) {
      entry.status = status;
    }
  }

  statusOf(key: string): SendStatus | undefined {
    return this.#entries.get(key)?.status;
  }

  #dropOld(): void {
    const oldest = this.#now() - REPEAT_WINDOW_MS;
    for (const [key, entry] of this.#entries) {
      if (entry.at <= oldest) {
        this.#entries.delete(key);
      }
    }
  }
}
