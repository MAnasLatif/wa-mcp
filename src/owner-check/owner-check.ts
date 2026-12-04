import { randomInt, timingSafeEqual } from "node:crypto";
import type { OwnerPassword } from "../approvals/approval-store.js";
import type { Logger } from "../logging/logger.js";
import type { SelfChat, SelfChatMessenger } from "./self-chat.js";

/** How long a PIN works. */
export const PIN_LIFETIME_MS = 5 * 60 * 1000;

/** PINs one link may send, so that a link cannot fill the owner's chat. */
export const PINS_PER_LINK = 3;

/** PINs the whole server may send in a window, because anyone can open a consent page. */
export const PINS_PER_WINDOW = 10;
export const PIN_WINDOW_MS = 10 * 60 * 1000;

/** Links with a PIN state, so that the memory stays bounded. The oldest go first. */
const MAX_LINKS = 300;

/** What a PIN confirms, as the owner reads it in WhatsApp and as it is bound to the page. */
export interface PinAction {
  /** Such as "add a webhook". */
  readonly what: string;
  /** The account that the action concerns, if one. */
  readonly account?: string;
  /** Such as "host api.example.com, chats: all". */
  readonly details?: string;
}

/** The one line that names an action. A PIN works only for the line it was sent for. */
export function describeAction(action: PinAction): string {
  const on = action.account === undefined ? "" : ` on ${action.account}`;
  const details =
    action.details === undefined || action.details === "" ? "" : ` → ${action.details}`;
  return `${action.what}${on}${details}`;
}

/** How the owner confirms on a page now. */
export type CheckMode =
  | {
      readonly kind: "pin";
      readonly accounts: readonly SelfChat[];
      /** The account that has the current PIN, and until when it works. */
      readonly sent?: { readonly accountId: string; readonly expiresAt: Date };
    }
  | { readonly kind: "password"; readonly reason: string };

export type SendResult =
  | { readonly kind: "sent"; readonly to: SelfChat; readonly expiresAt: Date }
  /** Nothing was sent; the reason is for the page. */
  | { readonly kind: "refused"; readonly message: string }
  /** Sending failed, so this link now asks for the owner password. */
  | { readonly kind: "fallback"; readonly message: string };

export type ConfirmResult =
  /** The account that got the PIN, where alerts about the change go. */
  | { readonly kind: "ok"; readonly pinAccountId?: string }
  /** A wrong PIN or password, which the page counts against the link. */
  | { readonly kind: "wrong"; readonly credential: "PIN" | "password" }
  | { readonly kind: "locked"; readonly until: Date }
  /** Nothing to check yet, or the PIN no longer fits; not counted. */
  | { readonly kind: "problem"; readonly message: string };

interface Pin {
  readonly code: string;
  readonly accountId: string;
  /** The action the PIN was sent for. */
  readonly action: string;
  readonly expiresAt: number;
  messageId: string | undefined;
  timer: NodeJS.Timeout | undefined;
}

interface LinkState {
  /** Sending failed once, so the link asks for the password from now on. */
  fallback: boolean;
  sends: number;
  pin: Pin | undefined;
}

const NO_ACCOUNT =
  "No WhatsApp account is connected, so confirm with the owner password instead of a PIN.";
const SEND_FAILED =
  "The PIN could not be sent to WhatsApp, so confirm with the owner password instead.";

/**
 * Confirms that the owner, and not a client that holds the link, acts on an owner page. The
 * owner picks a connected account, gets a PIN in its own chat, and types it. A client cannot
 * read that chat, because the PIN is a hidden security message. Without a reachable account
 * the page asks for the owner password, as before.
 */
export class OwnerCheck {
  readonly #messenger: SelfChatMessenger;
  readonly #logger: Logger;
  readonly #now: () => number;
  readonly #links = new Map<string, LinkState>();
  #recentSends: number[] = [];

  constructor(messenger: SelfChatMessenger, logger: Logger, now: () => number = Date.now) {
    this.#messenger = messenger;
    this.#logger = logger;
    this.#now = now;
  }

  mode(key: string): CheckMode {
    const state = this.#links.get(key);
    if (state?.fallback === true) {
      return { kind: "password", reason: SEND_FAILED };
    }
    const pin = this.#livePin(key);
    const accounts = this.#messenger.reachable();
    if (accounts.length === 0 && pin === undefined) {
      return { kind: "password", reason: NO_ACCOUNT };
    }
    return {
      kind: "pin",
      accounts,
      ...(pin === undefined
        ? {}
        : { sent: { accountId: pin.accountId, expiresAt: new Date(pin.expiresAt) } }),
    };
  }

  /** Sends a new PIN for the action to the chosen account's own chat. */
  async sendPin(key: string, accountId: string, action: PinAction): Promise<SendResult> {
    const mode = this.mode(key);
    if (mode.kind === "password") {
      return { kind: "refused", message: mode.reason };
    }
    const to = mode.accounts.find((account) => account.accountId === accountId);
    if (to === undefined) {
      return { kind: "refused", message: "Choose the WhatsApp account that gets the PIN." };
    }
    const state = this.#state(key);
    if (state.sends >= PINS_PER_LINK) {
      return {
        kind: "refused",
        message:
          "This link already sent the most PINs it may. Ask your AI assistant for a new link.",
      };
    }
    const now = this.#now();
    this.#recentSends = this.#recentSends.filter((at) => now - at < PIN_WINDOW_MS);
    if (this.#recentSends.length >= PINS_PER_WINDOW) {
      return {
        kind: "refused",
        message: "Many PINs were sent in the last minutes. Wait a few minutes, then try again.",
      };
    }
    state.sends += 1;
    this.#recentSends.push(now);
    this.#dropPin(state);
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const expiresAt = now + PIN_LIFETIME_MS;
    const described = describeAction(action);
    const pin: Pin = {
      code,
      accountId,
      action: described,
      expiresAt,
      messageId: undefined,
      timer: undefined,
    };
    state.pin = pin;
    try {
      pin.messageId = await this.#messenger.send(
        accountId,
        `PIN *${code}* to ${described}.\nIt works until ${clock(expiresAt)} UTC, once. If this wasn't you, ignore it, and never share the PIN.`,
      );
    } catch {
      state.pin = undefined;
      state.fallback = true;
      this.#logger.warn("owner_check.pin_failed", { accountId });
      return { kind: "fallback", message: SEND_FAILED };
    }
    // The PIN message goes away when the PIN stops working, also when nobody uses it.
    pin.timer = setTimeout(() => {
      if (state.pin === pin) {
        this.#dropPin(state);
      }
    }, PIN_LIFETIME_MS);
    pin.timer.unref();
    this.#logger.info("owner_check.pin_sent", { accountId });
    return { kind: "sent", to, expiresAt: new Date(expiresAt) };
  }

  /**
   * Checks what the owner typed. With an action, a PIN works only if it was sent for exactly
   * that action; without one, for any action of this link, such as deleting.
   */
  confirm(
    key: string,
    input: { readonly pin: string; readonly password: string },
    action: PinAction | undefined,
    password: OwnerPassword,
  ): ConfirmResult {
    const mode = this.mode(key);
    if (mode.kind === "password") {
      const check = password.check(input.password);
      if (check === "match") {
        return { kind: "ok" };
      }
      const until = password.lockedUntil;
      return check === "locked" && until !== undefined
        ? { kind: "locked", until }
        : { kind: "wrong", credential: "password" };
    }
    const state = this.#links.get(key);
    const pin = state?.pin;
    if (state === undefined || pin === undefined) {
      return {
        kind: "problem",
        message: "Choose your WhatsApp account and press Send PIN first.",
      };
    }
    if (pin.expiresAt <= this.#now()) {
      this.#dropPin(state);
      return { kind: "problem", message: "The PIN expired. Send a new one." };
    }
    if (action !== undefined && describeAction(action) !== pin.action) {
      return {
        kind: "problem",
        message: "The form changed after the PIN was sent. Send a new PIN for what it shows now.",
      };
    }
    const typed = input.pin.replace(/\s/g, "");
    if (typed === "") {
      return { kind: "problem", message: "Type the PIN from your WhatsApp." };
    }
    if (!sameCode(typed, pin.code)) {
      return { kind: "wrong", credential: "PIN" };
    }
    this.#dropPin(state);
    this.#logger.info("owner_check.pin_used", { accountId: pin.accountId });
    return { kind: "ok", pinAccountId: pin.accountId };
  }

  /** Forgets a link that was used or stopped working, and deletes its PIN message. */
  end(key: string): void {
    const state = this.#links.get(key);
    if (state !== undefined) {
      this.#dropPin(state);
      this.#links.delete(key);
    }
  }

  #livePin(key: string): Pin | undefined {
    const pin = this.#links.get(key)?.pin;
    return pin !== undefined && pin.expiresAt > this.#now() ? pin : undefined;
  }

  #state(key: string): LinkState {
    let state = this.#links.get(key);
    if (state === undefined) {
      while (this.#links.size >= MAX_LINKS) {
        const oldest = this.#links.keys().next().value;
        if (oldest === undefined) {
          break;
        }
        this.end(oldest);
      }
      state = { fallback: false, sends: 0, pin: undefined };
      this.#links.set(key, state);
    }
    return state;
  }

  /** Stops the current PIN and deletes its message for everyone. */
  #dropPin(state: LinkState): void {
    const { pin } = state;
    if (pin === undefined) {
      return;
    }
    state.pin = undefined;
    clearTimeout(pin.timer);
    if (pin.messageId !== undefined) {
      void this.#messenger.delete(pin.accountId, pin.messageId);
    }
  }
}

function sameCode(typed: string, code: string): boolean {
  const a = Buffer.from(typed);
  const b = Buffer.from(code);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The time of day in UTC, such as 09:45. */
export function clock(time: number): string {
  return new Date(time).toISOString().slice(11, 16);
}
