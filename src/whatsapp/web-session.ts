import type { EventEmitter } from "node:events";
import { rmSync } from "node:fs";
import { join } from "node:path";
import whatsapp from "whatsapp-web.js";
import { AccountError } from "../accounts/errors.js";
import type {
  CloseReason,
  ReceivedMessage,
  SessionEvents,
  SessionFactory,
  WhatsAppSession,
} from "../accounts/session.js";
import type { WhatsAppPort } from "../accounts/whatsapp-port.js";
import type { Browser } from "./browser.js";
import {
  toMessageView,
  type WebMessage,
  type WebPage,
  WebPort,
  type WebReader,
} from "./web-port.js";

/** Stops offering codes after a few minutes, so that a forgotten sign-in does not keep a browser open. */
const MAX_QR_CODES = 10;
const LOAD_TIMEOUT_MS = 300_000;

export interface WebSessionOptions extends Browser {
  readonly dataDirectory: string;
}

/**
 * Docker gives a container 64 MB of shared memory, which Chromium can fill with page data and
 * then lose a tab. This flag makes it use the temporary folder instead.
 */
const ALWAYS = ["--disable-dev-shm-usage"];

export function chromeArguments(options: Pick<Browser, "sandbox">): string[] {
  return options.sandbox ? ALWAYS : [...ALWAYS, "--no-sandbox"];
}

/** The part of the whatsapp-web.js client that a session uses. */
export interface WebClient extends Pick<EventEmitter, "on">, WebReader {
  initialize(): Promise<void>;
  destroy(): Promise<void>;
  /** Signs out of WhatsApp, closes the browser and deletes the profile. */
  logout(): Promise<void>;
  requestPairingCode(phoneNumber: string, showNotification?: boolean): Promise<string>;
  /** The private ID and the phone-number ID of each person, as far as WhatsApp Web knows them. */
  getContactLidAndPhone(
    userIds: string[],
  ): Promise<ReadonlyArray<{ readonly lid?: string; readonly pn?: string }>>;
  readonly pupBrowser?: WebBrowser | undefined;
  readonly pupPage?: (WebPage & WebTab) | null | undefined;
}

/** The browser tab reports a crash, after which every call into it waits forever. */
interface WebTab {
  once(event: "error", listener: () => void): unknown;
}

interface WebBrowser {
  once(event: "disconnected", listener: () => void): unknown;
  process(): { kill(signal: "SIGKILL"): boolean } | null;
}

export interface WebSessionTimeouts {
  readonly openMs: number;
  readonly closeMs: number;
}

/** Asking for a pairing code needs WhatsApp's server. */
const PAIRING_TIMEOUT_MS = 30_000;

/** Signing out needs WhatsApp's server, so it gets longer than closing. */
const LOGOUT_TIMEOUT_MS = 15_000;

/** Together with the grace period for requests, closing stays under the 10 seconds that Docker allows. */
export const DEFAULT_TIMEOUTS: WebSessionTimeouts = { openMs: 2_000, closeMs: 3_000 };

/** Translates the reasons of whatsapp-web.js, which mixes connection states and sentences. */
export function toCloseReason(reason: unknown): CloseReason {
  switch (reason) {
    case "LOGOUT":
    case "UNPAIRED":
    case "UNPAIRED_IDLE":
      return "signed_out";
    case "Max qrcode retries reached":
      return "sign_in_expired";
    case "CONFLICT":
      return "conflict";
    default:
      return "connection_lost";
  }
}

export class WebSession implements WhatsAppSession {
  readonly #client: WebClient;
  readonly #timeouts: WebSessionTimeouts;
  readonly #events: SessionEvents;
  readonly port: WhatsAppPort;
  #isStopped = false;
  #starting: Promise<void> | undefined;

  constructor(client: WebClient, events: SessionEvents, timeouts = DEFAULT_TIMEOUTS) {
    this.#client = client;
    this.#timeouts = timeouts;
    this.#events = events;
    this.port = new WebPort(client);
    client.on("qr", events.onQrCode);
    client.on("code", events.onPairingCode);
    client.on("authenticated", events.onSigningIn);
    client.on("ready", events.onReady);
    client.on("auth_failure", () => events.onClosed("signed_out"));
    client.on("disconnected", (reason) => events.onClosed(toCloseReason(reason)));
    client.on("message", (message: WebMessage) => {
      const received = toReceivedMessage(message, (ids) => client.getContactLidAndPhone(ids));
      if (received !== undefined) {
        events.onMessage(received);
      }
    });
  }

  async start(): Promise<void> {
    this.#starting = this.#client.initialize();
    await this.#starting;
    const lost = () => {
      if (!this.#isStopped) {
        this.#events.onClosed("connection_lost");
      }
    };
    this.#client.pupBrowser?.once("disconnected", lost);
    this.#client.pupPage?.once("error", lost);
  }

  async requestPairingCode(phoneNumber: string): Promise<string> {
    // The phone also shows a notification that leads to the place where the code is typed.
    const code = await withinTime(
      this.#client.requestPairingCode(phoneNumber, true),
      PAIRING_TIMEOUT_MS,
    );
    if (code === undefined) {
      throw new AccountError("WhatsApp did not send a pairing code in time. Ask for one again.");
    }
    return code;
  }

  /**
   * Signs out, so that the phone no longer lists this device. When WhatsApp does not answer in
   * time, the browser is closed anyway, and the caller deletes the profile.
   */
  async logout(): Promise<void> {
    if (this.#isStopped) {
      return;
    }
    await settleWithin(this.#starting ?? Promise.resolve(), this.#timeouts.openMs);
    const signedOut = await settleWithin(this.#client.logout(), LOGOUT_TIMEOUT_MS);
    if (!signedOut) {
      await this.stop();
      return;
    }
    this.#isStopped = true;
  }

  async stop(): Promise<void> {
    if (this.#isStopped) {
      return;
    }
    this.#isStopped = true;
    // The browser can appear at any moment while starting, so wait before closing it.
    await settleWithin(this.#starting ?? Promise.resolve(), this.#timeouts.openMs, () =>
      this.#client.destroy(),
    );
    const closed = await settleWithin(this.#client.destroy(), this.#timeouts.closeMs);
    if (!closed) {
      this.#client.pupBrowser?.process()?.kill("SIGKILL");
    }
  }
}

/** Looking up the other ID of a person needs WhatsApp Web, which may hang. */
const ID_LOOKUP_TIMEOUT_MS = 10_000;

/** Chats that are not a person or a group: statuses, broadcast lists and channels. */
const NOT_A_CHAT = /@(broadcast|newsletter)$/;

type IdLookup = (
  ids: string[],
) => Promise<
  ReadonlyArray<{ readonly lid?: string | undefined; readonly pn?: string | undefined }>
>;

/**
 * Turns a message that the library reports as received into the event of the session, or
 * undefined for one that no webhook should see: the account's own, a status, a broadcast list
 * or a channel post.
 */
export function toReceivedMessage(
  message: WebMessage,
  lookup: IdLookup,
): ReceivedMessage | undefined {
  if (message.fromMe || NOT_A_CHAT.test(message.from)) {
    return undefined;
  }
  const view = toMessageView(message);
  const chatId = view.chatId;
  return {
    message: view,
    chatIds: async () => {
      if (chatId.endsWith("@g.us")) {
        return [chatId];
      }
      try {
        const found = await withinTime(lookup([chatId]), ID_LOOKUP_TIMEOUT_MS);
        const other = found?.[0];
        const ids = [chatId, other?.lid, other?.pn].filter(
          (id): id is string => typeof id === "string" && id !== "",
        );
        return [...new Set(ids)];
      } catch {
        return [chatId];
      }
    },
  };
}

/** The result of the work, or undefined when it did not finish in time. */
async function withinTime<T>(work: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Reports whether the work finished in time. How it finished does not matter for closing. */
async function settleWithin(
  work: Promise<unknown>,
  timeoutMs: number,
  onStart?: () => Promise<void>,
): Promise<boolean> {
  onStart?.().catch(() => undefined);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const settled = work.then(
    () => true,
    () => true,
  );
  const isSettled = await Promise.race([settled, timeout]);
  clearTimeout(timer);
  return isSettled;
}

/** The folder in which whatsapp-web.js LocalAuth keeps the browser profile of an account. */
export function profileDirectory(dataDirectory: string, accountId: string): string {
  return join(dataDirectory, `session-${accountId}`);
}

/** The files with which Chromium marks a profile as open, naming the host and the process. */
const PROFILE_LOCKS = ["SingletonLock", "SingletonSocket", "SingletonCookie"];

/**
 * Removes the marks that a browser left in a profile when its container stopped. Docker gives
 * a recreated container a new host name, and Chromium then refuses the profile as open on
 * another computer. This is safe because the volume lock lets only this server use the
 * profiles, and an account never runs two sessions at once.
 */
export function removeProfileLocks(directory: string): void {
  for (const name of PROFILE_LOCKS) {
    rmSync(join(directory, name), { force: true });
  }
}

export function createWebSessionFactory(options: WebSessionOptions): SessionFactory {
  return (accountId, events) => {
    removeProfileLocks(profileDirectory(options.dataDirectory, accountId));
    return new WebSession(
      new whatsapp.Client({
        authStrategy: new whatsapp.LocalAuth({
          clientId: accountId,
          dataPath: options.dataDirectory,
        }),
        puppeteer: {
          executablePath: options.path,
          headless: true,
          args: chromeArguments(options),
          // The server closes its browsers itself, after finishing the requests in progress.
          handleSIGINT: false,
          handleSIGTERM: false,
          handleSIGHUP: false,
        },
        qrMaxRetries: MAX_QR_CODES,
        // A host with a tenth of a processor needs minutes to load WhatsApp Web, and the
        // library gives up after 30 seconds by default.
        authTimeoutMs: LOAD_TIMEOUT_MS,
        webVersionCache: { type: "none" },
      }),
      events,
    );
  };
}
