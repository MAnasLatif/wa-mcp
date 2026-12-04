import type { MessageView } from "./whatsapp-port.js";

/**
 * Every message that the server writes to the owner's own chat for security, such as a PIN or
 * an alert, starts with this. The account's own messages that start with it are hidden from
 * clients from the moment WhatsApp reports them, also before the send returns their ID, and
 * after a restart, when the registry below is empty.
 */
export const SECURITY_PREFIX = "🔐 wa-mcp";

/** Hidden at least as long as a Disable link in an alert works. */
export const HIDE_FOR_MS = 24 * 60 * 60 * 1000;

/** Entries per account, so that the memory stays bounded. The oldest go first. */
const MAX_ENTRIES = 500;

/**
 * The key of a message ID, such as 3EB0C0A1 in true_923001234567@c.us_3EB0C0A1. WhatsApp names
 * the same chat by a phone-number ID or a private ID, so the full ID of one message differs, and
 * only this part is compared.
 */
export function messageKey(messageId: string): string {
  return messageId.split("_")[2] ?? messageId;
}

interface Entries {
  /** Message keys, each with the time until which it stays hidden. */
  readonly keys: Map<string, number>;
}

/**
 * The security messages of each account, which no client and no webhook may see. A message is
 * hidden by its prefix, and by its ID once the send returns it, so that also an action by ID,
 * such as a reaction or a reply, finds nothing.
 */
export class SecurityMessages {
  readonly #accounts = new Map<string, Entries>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  hideMessage(accountId: string, messageId: string): void {
    remember(this.#entries(accountId).keys, messageKey(messageId), this.#now() + HIDE_FOR_MS);
  }

  /** Whether a message ID names a security message that is known. */
  isHiddenId(accountId: string, messageId: string): boolean {
    return this.#has(this.#accounts.get(accountId)?.keys, messageKey(messageId));
  }

  isHidden(accountId: string, message: MessageView): boolean {
    if (message.fromMe && message.body.trimStart().startsWith(SECURITY_PREFIX)) {
      return true;
    }
    return this.isHiddenId(accountId, message.id);
  }

  forgetAccount(accountId: string): void {
    this.#accounts.delete(accountId);
  }

  #entries(accountId: string): Entries {
    let entries = this.#accounts.get(accountId);
    if (entries === undefined) {
      entries = { keys: new Map() };
      this.#accounts.set(accountId, entries);
    }
    return entries;
  }

  /** Whether the value is hidden now. An expired one is dropped. */
  #has(map: Map<string, number> | undefined, value: string): boolean {
    const until = map?.get(value);
    if (until === undefined) {
      return false;
    }
    if (until <= this.#now()) {
      map?.delete(value);
      return false;
    }
    return true;
  }
}

function remember(map: Map<string, number>, value: string, until: number): void {
  map.delete(value);
  map.set(value, until);
  while (map.size > MAX_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    map.delete(oldest);
  }
}
