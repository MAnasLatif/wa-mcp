import { randomBytes } from "node:crypto";
import type { Logger } from "../logging/logger.js";
import type { AccountStore } from "../storage/account-store.js";
import { AccountError } from "./errors.js";
import { SecurityMessages } from "./security-messages.js";
import type { CloseReason, ReceivedMessage, SessionFactory, WhatsAppSession } from "./session.js";
import { shieldPort } from "./shielded-port.js";
import type { WhatsAppPort } from "./whatsapp-port.js";

const MAX_NAME_LENGTH = 60;

export type AccountStatus =
  | "disconnected"
  | "starting"
  | "waiting_for_sign_in"
  | "signing_in"
  | "connected";

export type AccountProblem = CloseReason | "start_failed";

export interface AccountSummary {
  readonly id: string;
  readonly name: string;
  readonly status: AccountStatus;
  readonly problem?: AccountProblem;
  /** When the server tries to connect again by itself, as an ISO date. */
  readonly nextRetryAt?: string;
}

export interface AccountManagerOptions {
  /** Deletes the session of an account from the data volume. */
  readonly deleteProfile?: (accountId: string) => Promise<void>;
  /** The waits before each automatic try to connect again. */
  readonly retryDelaysMs?: readonly number[];
  /** Receives each new message from someone else, with the account it arrived at. */
  readonly onMessage?: (accountId: string, received: ReceivedMessage) => void;
  /** The server's own security messages, which no client and no webhook may see. */
  readonly security?: SecurityMessages;
}

/** Five tries within about eight minutes, so that a short outage heals without the owner. */
export const RETRY_DELAYS_MS: readonly number[] = [5_000, 15_000, 45_000, 120_000, 300_000];

export type SignInState =
  | {
      readonly kind: "code";
      readonly code: string;
      readonly ageMs: number;
      /** The pairing code, if the owner asked for one instead of the QR code. */
      readonly pairingCode?: string;
    }
  | { readonly kind: "connected" }
  /** Starting, or, with scanned, signing in after the owner scanned the code. */
  | { readonly kind: "pending"; readonly scanned?: true }
  | { readonly kind: "disconnected"; readonly problem?: AccountProblem };

export { AccountError } from "./errors.js";

interface Account {
  readonly id: string;
  name: string;
  /** Whether the account is connected again after a restart. */
  connect: boolean;
  status: AccountStatus;
  problem: AccountProblem | undefined;
  qrCode: string | undefined;
  /** When the current code arrived, in milliseconds since the epoch. */
  qrCodeAt: number;
  /** How many codes the current session has received. */
  qrCodeCount: number;
  /** The latest pairing code, kept only while the account waits for sign-in. */
  pairingCode: string | undefined;
  session: WhatsAppSession | undefined;
  /** Automatic tries to connect again since the last successful connection. */
  retries: number;
  retryTimer: NodeJS.Timeout | undefined;
  nextRetryAt: number | undefined;
  /** Runs connecting and disconnecting one after another, so that no browser is left behind. */
  queue: Promise<void>;
  readonly watchers: Set<() => void>;
}

/** Close reasons after which connecting again needs the owner, so a restart does not retry. */
const NEEDS_OWNER: ReadonlySet<AccountProblem> = new Set(["signed_out", "sign_in_expired"]);

/**
 * Close reasons after which the server tries again by itself. A conflict is left out, because
 * WhatsApp Web was opened elsewhere and taking it back would push the other one out.
 */
const RETRYABLE: ReadonlySet<AccountProblem> = new Set(["connection_lost", "start_failed"]);

export class AccountManager {
  readonly #accounts = new Map<string, Account>();
  readonly #createSession: SessionFactory;
  readonly #store: AccountStore;
  readonly #logger: Logger;
  readonly #deleteProfile: (accountId: string) => Promise<void>;
  readonly #retryDelaysMs: readonly number[];
  readonly #onMessage: (accountId: string, received: ReceivedMessage) => void;
  readonly security: SecurityMessages;
  /** The latest write. The store runs writes in order, so this one finishes last. */
  #saving: Promise<void> = Promise.resolve();
  #isStopping = false;

  constructor(
    createSession: SessionFactory,
    store: AccountStore,
    logger: Logger,
    options: AccountManagerOptions = {},
  ) {
    this.#createSession = createSession;
    this.#store = store;
    this.#logger = logger;
    this.#deleteProfile = options.deleteProfile ?? (async () => undefined);
    this.#retryDelaysMs = options.retryDelaysMs ?? RETRY_DELAYS_MS;
    this.#onMessage = options.onMessage ?? (() => undefined);
    this.security = options.security ?? new SecurityMessages();
  }

  /** Reads the stored accounts, and connects again each one that was connected. */
  async restore(): Promise<void> {
    const result = await this.#store.load();
    if (result.kind === "damaged") {
      // The file name holds only a time, so it is safe to log.
      this.#logger.error("storage.accounts_damaged", { movedTo: result.movedTo });
      return;
    }
    for (const stored of result.accounts) {
      this.#accounts.set(stored.id, newAccount(stored.id, stored.name, stored.connect));
    }
    this.#logger.info("storage.accounts_restored", { count: result.accounts.length });
    for (const account of this.#accounts.values()) {
      if (account.connect) {
        this.#enqueue(account, async () => this.#open(account)).catch(() =>
          this.#logger.error("account.restore_failed", { accountId: account.id }),
        );
      }
    }
  }

  list(): readonly AccountSummary[] {
    return [...this.#accounts.values()].map(summarize);
  }

  add(requestedName: string): AccountSummary {
    const name = this.#validName(requestedName, undefined);
    const account = newAccount(`acc_${randomBytes(8).toString("hex")}`, name, false);
    this.#accounts.set(account.id, account);
    this.#logger.info("account.added", { accountId: account.id });
    this.#save();
    return summarize(account);
  }

  rename(id: string, requestedName: string): AccountSummary {
    const account = this.#get(id);
    account.name = this.#validName(requestedName, account);
    this.#save();
    return summarize(account);
  }

  /**
   * Signs the account out of WhatsApp, deletes its session and forgets it. A session that is
   * not connected cannot be signed out, so the phone keeps showing it as a linked device.
   */
  async remove(id: string): Promise<void> {
    const account = this.#get(id);
    await this.#enqueue(account, async () => {
      this.#cancelRetry(account);
      const { session } = account;
      account.session = undefined;
      if (session !== undefined) {
        try {
          await session.logout();
        } catch {
          this.#logger.error("account.logout_failed", { accountId: account.id });
        }
      }
      try {
        await this.#deleteProfile(account.id);
      } catch {
        this.#logger.error("account.delete_failed", { accountId: account.id });
      }
      this.#accounts.delete(account.id);
      this.security.forgetAccount(account.id);
      this.#logger.info("account.removed", { accountId: account.id });
      this.#update(account, "disconnected");
      this.#save();
    });
    await this.#saving;
  }

  async connect(id: string): Promise<AccountSummary> {
    const account = this.#get(id);
    this.#cancelRetry(account);
    account.retries = 0;
    await this.#enqueue(account, async () => {
      if (account.session === undefined) {
        this.#open(account);
      }
    });
    this.#setConnect(account, true);
    return summarize(account);
  }

  async disconnect(id: string): Promise<AccountSummary> {
    const account = this.#get(id);
    this.#cancelRetry(account);
    await this.#enqueue(account, () => this.#close(account, undefined));
    this.#setConnect(account, false);
    return summarize(account);
  }

  /**
   * Returns what the tools can do with a connected account. Every tool asks for the account by
   * its ID, so one account never reaches another.
   *
   * @throws {AccountError} when the account does not exist or is not connected
   */
  port(id: string): WhatsAppPort {
    return shieldPort(this.ownerPort(id), id, this.security);
  }

  /**
   * The port without the shield, only for the server's own messages to the owner, such as a
   * PIN. Never give it to a tool.
   *
   * @throws {AccountError} when the account does not exist or is not connected
   */
  ownerPort(id: string): WhatsAppPort {
    const account = this.#get(id);
    if (account.status !== "connected" || account.session === undefined) {
      throw new AccountError(
        "This account is not connected. Connect it with wa_connect_account, then try again.",
      );
    }
    return account.session.port;
  }

  /**
   * Asks for a pairing code for the account's own phone number, while it waits for sign-in.
   * The phone number has its country code and only digits.
   */
  async requestPairingCode(id: string, phoneNumber: string): Promise<string> {
    const account = this.#get(id);
    const { session } = account;
    if (account.status !== "waiting_for_sign_in" || session === undefined) {
      throw new AccountError(
        account.status === "connected"
          ? "The account is connected. No code is needed."
          : "A pairing code is available only while the account waits for sign-in. Connect it, call wa_get_sign_in_code until it shows a QR code, then ask again.",
      );
    }
    const code = await session.requestPairingCode(phoneNumber);
    if (account.session === session) {
      this.#receivePairingCode(account, code);
    }
    return code;
  }

  /**
   * Waits for something that the owner can act on, or for the scan, but never longer than the
   * given time.
   */
  async waitForSignIn(id: string, timeoutMs: number, signal?: AbortSignal): Promise<SignInState> {
    const account = this.#get(id);
    const deadline = Date.now() + timeoutMs;
    let state = signInState(account);
    // After the scan, the owner has done their part, so the caller hears of it at once.
    while (
      state.kind === "pending" &&
      state.scanned !== true &&
      Date.now() < deadline &&
      !signal?.aborted
    ) {
      await waitForChange(account, deadline - Date.now(), signal);
      state = signInState(account);
    }
    return state;
  }

  /**
   * Closes every account and keeps whether it is connected again after the restart. Waits
   * for the last write, so that the next server reads the current list.
   */
  async stop(): Promise<void> {
    this.#isStopping = true;
    for (const account of this.#accounts.values()) {
      this.#cancelRetry(account);
    }
    await Promise.all(
      [...this.#accounts.values()].map((account) =>
        this.#enqueue(account, () => this.#close(account, undefined)),
      ),
    );
    await this.#saving;
  }

  /** Normalizes a name, and refuses an empty, long or taken one. */
  #validName(requested: string, owner: Account | undefined): string {
    const name = requested.trim().replace(/\s+/g, " ");
    if (name === "" || name.length > MAX_NAME_LENGTH) {
      throw new AccountError(`The name must have 1 to ${MAX_NAME_LENGTH} characters.`);
    }
    const isTaken = [...this.#accounts.values()].some(
      (account) => account !== owner && account.name.toLowerCase() === name.toLowerCase(),
    );
    if (isTaken) {
      throw new AccountError("An account with this name already exists. Choose another name.");
    }
    return name;
  }

  /** Connects again after a wait that grows with every try, and gives up after the last. */
  #scheduleRetry(account: Account): void {
    const delay = this.#retryDelaysMs[account.retries];
    if (delay === undefined) {
      this.#logger.error("account.retries_exhausted", { accountId: account.id });
      return;
    }
    account.retries += 1;
    account.nextRetryAt = Date.now() + delay;
    this.#logger.info("account.retry_scheduled", {
      accountId: account.id,
      attempt: account.retries,
      delayMs: delay,
    });
    account.retryTimer = setTimeout(() => {
      account.retryTimer = undefined;
      account.nextRetryAt = undefined;
      this.#enqueue(account, async () => {
        if (account.session === undefined && account.connect && !this.#isStopping) {
          this.#open(account);
        }
      }).catch(() => this.#logger.error("account.retry_failed", { accountId: account.id }));
    }, delay);
    account.retryTimer.unref();
  }

  #cancelRetry(account: Account): void {
    clearTimeout(account.retryTimer);
    account.retryTimer = undefined;
    account.nextRetryAt = undefined;
  }

  #get(id: string): Account {
    const account = this.#accounts.get(id);
    if (account === undefined) {
      throw new AccountError("There is no account with this ID. List the accounts to see the IDs.");
    }
    return account;
  }

  #enqueue(account: Account, task: () => Promise<void>): Promise<void> {
    const result = account.queue.then(task);
    account.queue = result.catch(() => undefined);
    return result;
  }

  #open(account: Account): void {
    // Events of an earlier session can still arrive, and must not change the account.
    const ifCurrent = (change: () => void) => {
      if (account.session === session) {
        change();
      }
    };
    const closeLater = (problem: AccountProblem) =>
      ifCurrent(() => {
        this.#enqueue(account, async () => {
          if (account.session === session) {
            await this.#close(account, problem);
          }
        }).catch(() => this.#logger.error("account.close_failed", { accountId: account.id }));
      });

    const session: WhatsAppSession = this.#createSession(account.id, {
      onQrCode: (code) => ifCurrent(() => this.#receiveCode(account, code)),
      onPairingCode: (code) => ifCurrent(() => this.#receivePairingCode(account, code)),
      onSigningIn: () => ifCurrent(() => this.#update(account, "signing_in")),
      onReady: () =>
        ifCurrent(() => {
          account.retries = 0;
          this.#update(account, "connected");
        }),
      onClosed: closeLater,
      onMessage: (received) =>
        ifCurrent(() => {
          // Webhooks get only others' messages already; this keeps it so if that ever changes.
          if (this.security.isHidden(account.id, received.message)) {
            return;
          }
          try {
            this.#onMessage(account.id, received);
          } catch {
            // A listener must never break the session that reported the message.
            this.#logger.error("account.message_listener_failed", { accountId: account.id });
          }
        }),
    });
    account.session = session;
    account.problem = undefined;
    account.qrCodeCount = 0;
    this.#update(account, "starting");
    session.start().catch(() => closeLater("start_failed"));
  }

  async #close(account: Account, problem: AccountProblem | undefined): Promise<void> {
    const { session } = account;
    if (session === undefined) {
      return;
    }
    account.session = undefined;
    try {
      await session.stop();
    } catch {
      this.#logger.error("account.stop_failed", { accountId: account.id });
    }
    account.problem = problem;
    this.#update(account, "disconnected");
    if (problem !== undefined && NEEDS_OWNER.has(problem)) {
      this.#setConnect(account, false);
    } else if (
      problem !== undefined &&
      RETRYABLE.has(problem) &&
      account.connect &&
      !this.#isStopping &&
      this.#accounts.has(account.id)
    ) {
      this.#scheduleRetry(account);
    }
  }

  #setConnect(account: Account, connect: boolean): void {
    if (account.connect !== connect) {
      account.connect = connect;
      this.#save();
    }
  }

  /** A failed write is reported, and never stops the server or another account. */
  #save(): void {
    const accounts = [...this.#accounts.values()].map(({ id, name, connect }) => ({
      id,
      name,
      connect,
    }));
    this.#saving = this.#store
      .save(accounts)
      .catch(() => this.#logger.error("storage.save_failed"));
  }

  #receiveCode(account: Account, code: string): void {
    account.qrCodeAt = Date.now();
    account.qrCodeCount += 1;
    // Shows whether WhatsApp Web keeps replacing the code, which it stops doing when the
    // browser is short of processor or memory.
    this.#logger.info("account.sign_in_code", {
      accountId: account.id,
      number: account.qrCodeCount,
    });
    this.#update(account, "waiting_for_sign_in", code);
  }

  #receivePairingCode(account: Account, code: string): void {
    if (account.status !== "waiting_for_sign_in") {
      return;
    }
    account.pairingCode = code;
    for (const notify of [...account.watchers]) {
      notify();
    }
  }

  #update(account: Account, status: AccountStatus, qrCode?: string): void {
    const isChange = account.status !== status;
    account.status = status;
    account.qrCode = qrCode;
    if (status !== "waiting_for_sign_in") {
      account.pairingCode = undefined;
    }
    if (isChange) {
      this.#logger.info("account.status", {
        accountId: account.id,
        status,
        ...(account.problem === undefined ? {} : { problem: account.problem }),
      });
    }
    for (const notify of [...account.watchers]) {
      notify();
    }
  }
}

function newAccount(id: string, name: string, connect: boolean): Account {
  return {
    id,
    name,
    connect,
    status: "disconnected",
    problem: undefined,
    qrCode: undefined,
    qrCodeAt: 0,
    qrCodeCount: 0,
    pairingCode: undefined,
    session: undefined,
    retries: 0,
    retryTimer: undefined,
    nextRetryAt: undefined,
    queue: Promise.resolve(),
    watchers: new Set(),
  };
}

function summarize(account: Account): AccountSummary {
  const { id, name, status, problem, nextRetryAt } = account;
  return {
    id,
    name,
    status,
    ...(problem === undefined ? {} : { problem }),
    ...(nextRetryAt === undefined ? {} : { nextRetryAt: new Date(nextRetryAt).toISOString() }),
  };
}

function signInState(account: Account): SignInState {
  switch (account.status) {
    case "connected":
      return { kind: "connected" };
    case "disconnected":
      return {
        kind: "disconnected",
        ...(account.problem === undefined ? {} : { problem: account.problem }),
      };
    case "waiting_for_sign_in":
      return account.qrCode === undefined
        ? { kind: "pending" }
        : {
            kind: "code",
            code: account.qrCode,
            ageMs: Date.now() - account.qrCodeAt,
            ...(account.pairingCode === undefined ? {} : { pairingCode: account.pairingCode }),
          };
    case "signing_in":
      return { kind: "pending", scanned: true };
    default:
      return { kind: "pending" };
  }
}

function waitForChange(account: Account, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      account.watchers.delete(finish);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    account.watchers.add(finish);
    signal?.addEventListener("abort", finish, { once: true });
  });
}
