import { randomBytes } from "node:crypto";
import type { ReceivedMessage } from "../accounts/session.js";
import type { Logger } from "../logging/logger.js";
import { EndpointError, postJson } from "./endpoint.js";
import { deliveryHeaders } from "./signature.js";
import type { DueDelivery, Webhook, WebhookStore } from "./webhook-store.js";

/** The event of a new message from someone else. */
export const MESSAGE_EVENT = "message.received";

/** The event that wa_test_webhook sends, which carries no message. */
export const TEST_EVENT = "webhook.test";

/**
 * The waits after each failed try: seven tries within about two hours, so that an endpoint that
 * restarts or is briefly down still receives everything.
 */
export const RETRY_DELAYS_MS: readonly number[] = [
  5_000, 30_000, 120_000, 600_000, 1_800_000, 3_600_000,
];

/** Webhooks served at the same time. Each webhook gets one delivery at a time, in order. */
const CONCURRENCY = 4;

/** How often old finished deliveries are dropped. */
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;

/** A short-lived link to the file of a message, for the receiver to download it. */
export type MediaLinkFactory = (
  accountId: string,
  messageId: string,
) => { readonly url: string; readonly expiresAt: Date };

export interface DispatcherOptions {
  readonly store: WebhookStore;
  readonly logger: Logger;
  /** Allows http and local addresses, only in development. */
  readonly allowLocal: boolean;
  readonly mediaLink?: MediaLinkFactory;
  readonly retryDelaysMs?: readonly number[];
  readonly timeoutMs?: number;
  readonly now?: () => number;
}

export interface TestResult {
  readonly ok: boolean;
  /** The HTTP status of the answer, or null when none came. */
  readonly status: number | null;
  readonly error: string | null;
  readonly durationMs: number;
}

/** Whether a webhook wants a message, asking for the other IDs of the chat only when needed. */
async function matches(
  webhook: Webhook,
  chatIds: () => Promise<readonly string[]>,
): Promise<boolean> {
  if (webhook.allChats) {
    return true;
  }
  const ids = await chatIds();
  return webhook.chats.some((chat) => ids.includes(chat.id));
}

/**
 * Turns new messages into deliveries and sends them, one at a time and in order for each
 * webhook. Each delivery is stored before it is sent, so a restart sends what was left. The
 * receiver may get a delivery twice, after a restart in the middle of a send, and recognizes it
 * by its webhook-id.
 */
export class WebhookDispatcher {
  readonly #store: WebhookStore;
  readonly #logger: Logger;
  readonly #allowLocal: boolean;
  readonly #mediaLink: MediaLinkFactory | undefined;
  readonly #retryDelaysMs: readonly number[];
  readonly #timeoutMs: number | undefined;
  readonly #now: () => number;
  /** The delivery in progress of each webhook that is being served. */
  readonly #inFlight = new Map<string, AbortController>();
  readonly #receiving = new Set<Promise<void>>();
  #timer: NodeJS.Timeout | undefined;
  #pruneTimer: NodeJS.Timeout | undefined;
  #running = false;

  constructor(options: DispatcherOptions) {
    this.#store = options.store;
    this.#logger = options.logger;
    this.#allowLocal = options.allowLocal;
    this.#mediaLink = options.mediaLink;
    this.#retryDelaysMs = options.retryDelaysMs ?? RETRY_DELAYS_MS;
    this.#timeoutMs = options.timeoutMs;
    this.#now = options.now ?? Date.now;
  }

  /** Starts sending, including what waited from before a restart. */
  start(): void {
    this.#running = true;
    this.#prune();
    this.#pruneTimer = setInterval(() => this.#prune(), PRUNE_INTERVAL_MS);
    this.#pruneTimer.unref();
    this.#pump();
  }

  /**
   * Stops sending. A delivery in progress is stopped and stays waiting, so the next start
   * sends it again.
   */
  async stop(): Promise<void> {
    this.#running = false;
    clearTimeout(this.#timer);
    clearInterval(this.#pruneTimer);
    await Promise.allSettled([...this.#receiving]);
    for (const controller of this.#inFlight.values()) {
      controller.abort();
    }
    while (this.#inFlight.size > 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  /** Stores a delivery for each webhook of the account that wants this message. */
  receive(accountId: string, received: ReceivedMessage): void {
    if (!this.#running) {
      return;
    }
    const work = this.#receive(accountId, received)
      .catch(() => this.#logger.error("webhook.receive_failed", { accountId }))
      .finally(() => this.#receiving.delete(work));
    this.#receiving.add(work);
  }

  /** Wakes the sender, after a webhook was turned on. */
  wake(): void {
    if (this.#running) {
      this.#pump();
    }
  }

  /** Sends a test event at once, without storing it, and reports how the endpoint answered. */
  async test(webhook: Webhook): Promise<TestResult> {
    const id = `msg_${randomBytes(12).toString("hex")}`;
    const body = JSON.stringify({
      type: TEST_EVENT,
      timestamp: new Date(this.#now()).toISOString(),
      data: { webhook_id: webhook.id, account_id: webhook.accountId },
    });
    const startedAt = performance.now();
    const outcome = await this.#post(webhook, id, body);
    const durationMs = Math.round(performance.now() - startedAt);
    this.#logger.info("webhook.tested", {
      webhookId: webhook.id,
      ok: outcome.ok,
      ...(outcome.status === null ? {} : { status: outcome.status }),
      durationMs,
    });
    return { ...outcome, durationMs };
  }

  async #receive(accountId: string, received: ReceivedMessage): Promise<void> {
    const webhooks = this.#store.enabledFor(accountId);
    if (webhooks.length === 0) {
      return;
    }
    let ids: Promise<readonly string[]> | undefined;
    const chatIds = () => {
      ids ??= received.chatIds();
      return ids;
    };
    let stored = false;
    for (const webhook of webhooks) {
      if (!(await matches(webhook, chatIds))) {
        continue;
      }
      const payload = JSON.stringify({
        type: MESSAGE_EVENT,
        timestamp: new Date(this.#now()).toISOString(),
        data: { webhook_id: webhook.id, account_id: accountId, message: received.message },
      });
      const deliveryId = this.#store.enqueue(webhook.id, MESSAGE_EVENT, payload);
      if (deliveryId === undefined) {
        this.#logger.warn("webhook.queue_full", { webhookId: webhook.id });
      } else {
        stored = true;
      }
    }
    if (stored && this.#running) {
      this.#pump();
    }
  }

  /** Starts as many due deliveries as allowed, then waits for the next one. */
  #pump(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (!this.#running) {
      return;
    }
    const free = CONCURRENCY - this.#inFlight.size;
    if (free <= 0) {
      return;
    }
    const due = this.#store.due(free, new Set(this.#inFlight.keys()));
    for (const delivery of due) {
      const controller = new AbortController();
      this.#inFlight.set(delivery.webhookId, controller);
      this.#deliver(delivery, controller.signal)
        .catch(() => this.#logger.error("webhook.delivery_crashed", { deliveryId: delivery.id }))
        .finally(() => {
          this.#inFlight.delete(delivery.webhookId);
          this.#pump();
        });
    }
    if (due.length < free) {
      const next = this.#store.nextDueAt();
      // A due one that was not started belongs to a webhook in progress, whose end starts the
      // pump again.
      if (next !== undefined && next > this.#now()) {
        this.#timer = setTimeout(() => this.#pump(), next - this.#now());
        this.#timer.unref();
      }
    }
  }

  async #deliver(delivery: DueDelivery, signal: AbortSignal): Promise<void> {
    const webhook = this.#store.get(delivery.webhookId);
    if (webhook === undefined || !webhook.enabled) {
      return;
    }
    const body = this.#withMedia(delivery);
    const startedAt = performance.now();
    const outcome = await this.#post(webhook, delivery.id, body, signal);
    if (!this.#running || signal.aborted) {
      // The server stops. The delivery stays waiting, and the next start sends it.
      return;
    }
    const fields = {
      webhookId: webhook.id,
      deliveryId: delivery.id,
      attempt: delivery.attempts + 1,
      durationMs: Math.round(performance.now() - startedAt),
      ...(outcome.status === null ? {} : { status: outcome.status }),
    };
    if (outcome.ok && outcome.status !== null) {
      this.#store.recordSuccess(delivery.id, outcome.status);
      this.#logger.info("webhook.delivered", fields);
      return;
    }
    const error = outcome.error ?? "status";
    const delay = this.#retryDelaysMs[delivery.attempts];
    if (delay === undefined) {
      const disabled = this.#store.recordFailure(delivery.id, outcome.status, error);
      this.#logger.error("webhook.delivery_failed", { ...fields, error });
      if (disabled) {
        this.#logger.error("webhook.disabled", { webhookId: webhook.id, reason: "failing" });
      }
      return;
    }
    this.#store.recordRetry(delivery.id, outcome.status, error, this.#now() + delay);
    this.#logger.warn("webhook.delivery_retry", { ...fields, error, delayMs: delay });
  }

  /** Adds a fresh download link for a message with a file, since links expire after minutes. */
  #withMedia(delivery: DueDelivery): string {
    if (this.#mediaLink === undefined || delivery.eventType !== MESSAGE_EVENT) {
      return delivery.payload;
    }
    const event = JSON.parse(delivery.payload) as {
      data: { message?: { id?: string; hasMedia?: boolean }; media?: unknown };
    };
    const message = event.data.message;
    if (message?.hasMedia !== true || typeof message.id !== "string") {
      return delivery.payload;
    }
    const link = this.#mediaLink(delivery.accountId, message.id);
    event.data.media = { url: link.url, expires_at: link.expiresAt.toISOString() };
    return JSON.stringify(event);
  }

  async #post(
    webhook: Webhook,
    id: string,
    body: string,
    signal?: AbortSignal,
  ): Promise<Omit<TestResult, "durationMs">> {
    const credentials = this.#store.credentialsOf(webhook.id);
    if (credentials === undefined) {
      return { ok: false, status: null, error: "deleted" };
    }
    try {
      const status = await postJson({
        url: new URL(webhook.url),
        body,
        headers: {
          ...Object.fromEntries(credentials.headers),
          ...deliveryHeaders(credentials.secret, id, Math.floor(this.#now() / 1000), body),
        },
        allowLocal: this.#allowLocal,
        ...(this.#timeoutMs === undefined ? {} : { timeoutMs: this.#timeoutMs }),
        ...(signal === undefined ? {} : { signal }),
      });
      const ok = status >= 200 && status < 300;
      return { ok, status, error: ok ? null : "status" };
    } catch (error) {
      return {
        ok: false,
        status: null,
        error: error instanceof EndpointError ? error.code : "connection_failed",
      };
    }
  }

  #prune(): void {
    try {
      this.#store.prune();
    } catch {
      this.#logger.error("webhook.prune_failed");
    }
  }
}
