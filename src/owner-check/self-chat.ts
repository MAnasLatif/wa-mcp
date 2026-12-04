import type { AccountManager } from "../accounts/account-manager.js";
import { SECURITY_PREFIX, SecurityMessages } from "../accounts/security-messages.js";
import type { Logger } from "../logging/logger.js";

/** A connected account to which the server can write in its own chat ("Message yourself"). */
export interface SelfChat {
  readonly accountId: string;
  readonly name: string;
  /** The number with most digits hidden, such as +92 •••• 4567, or a note when unknown. */
  readonly masked: string;
}

/** Shows only the start and the end of a number, so the page never holds the whole of it. */
export function maskNumber(ownId: string): string {
  const digits = /^(\d+)@c\.us$/.exec(ownId)?.[1];
  if (digits === undefined || digits.length < 8) {
    return "number hidden";
  }
  return `+${digits.slice(0, 2)} •••• ${digits.slice(-4)}`;
}

/**
 * Writes the server's security messages, such as a PIN or an alert, to an account's own chat.
 * Each one is hidden from clients and webhooks before it is sent, by a marker, and after, by
 * its ID, so that no client can read it at any moment.
 */
export class SelfChatMessenger {
  readonly #accounts: AccountManager;
  readonly #logger: Logger;

  constructor(accounts: AccountManager, logger: Logger) {
    this.#accounts = accounts;
    this.#logger = logger;
  }

  /** The connected accounts whose own chat can be reached, in the order of the account list. */
  reachable(): readonly SelfChat[] {
    const found: SelfChat[] = [];
    for (const account of this.#accounts.list()) {
      if (account.status !== "connected") {
        continue;
      }
      try {
        const ownId = this.#accounts.ownerPort(account.id).ownId();
        if (ownId !== null) {
          found.push({ accountId: account.id, name: account.name, masked: maskNumber(ownId) });
        }
      } catch {
        // Disconnected between the list and the port.
      }
    }
    return found;
  }

  /**
   * Sends the text after the security prefix and returns the message ID.
   *
   * @throws when the account is not connected or WhatsApp refuses the message
   */
  async send(accountId: string, text: string): Promise<string> {
    const port = this.#accounts.ownerPort(accountId);
    const ownId = port.ownId();
    if (ownId === null) {
      throw new Error("The account's own chat is not known.");
    }
    const marker = SecurityMessages.newMarker();
    this.#accounts.security.hideMarker(accountId, marker);
    const sent = await port.send({ chatId: ownId, text: `${SECURITY_PREFIX} ${marker}\n${text}` });
    this.#accounts.security.hideMessage(accountId, sent.id);
    return sent.id;
  }

  /** Deletes a security message for everyone. It stays hidden while its entry lasts. */
  async delete(accountId: string, messageId: string): Promise<void> {
    try {
      await this.#accounts.ownerPort(accountId).deleteMessage(messageId, true);
    } catch {
      // Best effort: the message stays hidden from clients either way.
      this.#logger.warn("owner_check.delete_failed", { accountId });
    }
  }
}
