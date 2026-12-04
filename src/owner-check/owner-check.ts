import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { Logger } from "../logging/logger.js";
import type { SelfChat, SelfChatMessenger } from "./self-chat.js";

/** How long a PIN works. */
export const PIN_LIFETIME_MS = 5 * 60 * 1000;

/** PINs one link may send, so that a link cannot fill the owner's chat. */
export const PINS_PER_LINK = 3;

/** PINs the whole server may send in a window, because anyone can open a consent page. */
export const PINS_PER_WINDOW = 10;
export const PIN_WINDOW_MS = 10 * 60 * 1000;

/**
 * How long the browser that typed the right PIN may use the page. No owner link works longer, so
 * the session ends with its link at the latest.
 */
export const SESSION_LIFETIME_MS = 30 * 60 * 1000;

/** Links with a PIN state, so that the memory stays bounded. The oldest go first. */
const MAX_LINKS = 300;

/** What a PIN opens, as the owner reads it in WhatsApp. */
export interface PinAction {
  /** Such as "the webhook page". */
  readonly what: string;
  /** The account that the page concerns, if one. */
  readonly account?: string;
}

/** The one line that names what a PIN opens. */
export function describeAction(action: PinAction): string {
  return action.account === undefined ? action.what : `${action.what} for ${action.account}`;
}

/** How the owner can confirm on a page now. */
export type CheckMode =
  | {
      readonly kind: "pin";
      readonly accounts: readonly SelfChat[];
      /** The account that has the current PIN, and until when it works. */
      readonly sent?: { readonly accountId: string; readonly expiresAt: Date };
    }
  /** No account is connected, so no PIN can be sent. */
  | { readonly kind: "no_account" };

export type SendResult =
  | { readonly kind: "sent"; readonly to: SelfChat; readonly expiresAt: Date }
  /** Nothing was sent; the reason is for the page. */
  | { readonly kind: "refused"; readonly message: string };

export type ConfirmResult =
  /** The session to give the browser, and the account that got the PIN. */
  | { readonly kind: "ok"; readonly session: string; readonly pinAccountId: string }
  /** A wrong PIN, which the page counts against the link. */
  | { readonly kind: "wrong" }
  /** Nothing to check yet, or the PIN no longer works; not counted. */
  | { readonly kind: "problem"; readonly message: string };

/** A browser that typed the right PIN for a link. */
export interface Verified {
  /** The account that got the PIN, where alerts about the change go first. */
  readonly pinAccountId: string;
}

interface Pin {
  readonly code: string;
  readonly accountId: string;
  readonly expiresAt: number;
  messageId: string | undefined;
  timer: NodeJS.Timeout | undefined;
}

interface Session {
  /** Only the hash is kept, so that a memory dump holds no working session. */
  readonly hash: Buffer;
  readonly pinAccountId: string;
  readonly expiresAt: number;
}

interface LinkState {
  sends: number;
  pin: Pin | undefined;
  session: Session | undefined;
}

export const NO_ACCOUNT =
  "No WhatsApp account is connected, so no PIN can be sent. Connect an account first, then open this link again.";

/**
 * Confirms that the owner, and not a client that holds the link, opens an owner page. The owner
 * picks a connected account, gets a PIN in its own chat, and types it. A client cannot read that
 * chat, because the PIN is a hidden security message. The right PIN gives this browser a session
 * for the link, and only then does the page show what it holds.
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
    const pin = this.#livePin(key);
    const accounts = this.#messenger.reachable();
    if (accounts.length === 0 && pin === undefined) {
      return { kind: "no_account" };
    }
    return {
      kind: "pin",
      accounts,
      ...(pin === undefined
        ? {}
        : { sent: { accountId: pin.accountId, expiresAt: new Date(pin.expiresAt) } }),
    };
  }

  /** Sends a new PIN for the page to the chosen account's own chat. */
  async sendPin(key: string, accountId: string, action: PinAction): Promise<SendResult> {
    const mode = this.mode(key);
    if (mode.kind === "no_account") {
      return { kind: "refused", message: NO_ACCOUNT };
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
    const pin: Pin = { code, accountId, expiresAt, messageId: undefined, timer: undefined };
    state.pin = pin;
    try {
      pin.messageId = await this.#messenger.send(
        accountId,
        "PIN",
        pinMessage(code, action, expiresAt),
      );
    } catch {
      state.pin = undefined;
      this.#logger.warn("owner_check.pin_failed", { accountId });
      return {
        kind: "refused",
        message:
          "The PIN could not be sent to WhatsApp. Check that the phone is online, then send a new PIN.",
      };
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

  /** Checks the PIN that the owner typed. The right one gives a session for the link. */
  confirm(key: string, typedPin: string): ConfirmResult {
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
    const typed = typedPin.replace(/\s/g, "");
    if (typed === "") {
      return { kind: "problem", message: "Type the PIN from your WhatsApp." };
    }
    if (!sameCode(typed, pin.code)) {
      return { kind: "wrong" };
    }
    this.#dropPin(state);
    const session = randomBytes(32).toString("base64url");
    state.session = {
      hash: hashOf(session),
      pinAccountId: pin.accountId,
      expiresAt: this.#now() + SESSION_LIFETIME_MS,
    };
    this.#logger.info("owner_check.pin_used", { accountId: pin.accountId });
    return { kind: "ok", session, pinAccountId: pin.accountId };
  }

  /** The verified browser of a link, when the given session is the link's live one. */
  verified(key: string, session: string | undefined): Verified | undefined {
    const current = this.#links.get(key)?.session;
    if (session === undefined || current === undefined || current.expiresAt <= this.#now()) {
      return undefined;
    }
    return timingSafeEqual(hashOf(session), current.hash)
      ? { pinAccountId: current.pinAccountId }
      : undefined;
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
      state = { sends: 0, pin: undefined, session: undefined };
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

/**
 * The PIN alone on its line, in bold, so that an owner who is not technical sees it at once.
 * The space splits it into two groups of three, which are easier to read and type.
 */
function pinMessage(code: string, action: PinAction, expiresAt: number): string {
  return `*${code.slice(0, 3)} ${code.slice(3)}*\n\nOpens ${describeAction(action)}.\nWorks once, until ${clock(expiresAt)} UTC. Never share it. If you did not ask for it, ignore it.`;
}

function hashOf(value: string): Buffer {
  return createHash("sha256").update(value).digest();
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
