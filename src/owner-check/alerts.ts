import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Logger } from "../logging/logger.js";
import type { ClientApproval } from "../oauth/oauth-route.js";
import { readSmallBody } from "../server/form.js";
import { escapeHtml, PAGE_HEADERS, page } from "../server/html-page.js";
import type { WebhookChange } from "../webhooks/setup-route.js";
import { clock } from "./owner-check.js";
import type { SelfChatMessenger } from "./self-chat.js";

/** How long the Disable link of an alert works. */
export const DISABLE_LINK_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** Old links are dropped first when there are more, so that the memory stays bounded. */
const MAX_LINKS = 200;

/** A token of 32 random bytes in base64url: 43 characters. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type DisableTarget =
  | { readonly kind: "webhook"; readonly webhookId: string; readonly name: string }
  | { readonly kind: "client"; readonly clientId: string; readonly name: string };

interface Entry {
  readonly target: DisableTarget;
  readonly expiresAt: number;
}

/**
 * One-time links that turn something off at once. They need no PIN and no password: turning a
 * webhook or an app off is always safe, and the owner may be in a hurry.
 */
export class DisableLinks {
  readonly #entries = new Map<string, Entry>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  create(target: DisableTarget): string {
    for (const [token, entry] of this.#entries) {
      if (entry.expiresAt <= this.#now() || this.#entries.size >= MAX_LINKS) {
        this.#entries.delete(token);
      }
    }
    const token = randomBytes(32).toString("base64url");
    this.#entries.set(token, { target, expiresAt: this.#now() + DISABLE_LINK_LIFETIME_MS });
    return token;
  }

  resolve(token: string): DisableTarget | undefined {
    if (!TOKEN_PATTERN.test(token)) {
      return undefined;
    }
    const entry = this.#entries.get(token);
    if (entry === undefined || entry.expiresAt <= this.#now()) {
      this.#entries.delete(token);
      return undefined;
    }
    return entry.target;
  }

  revoke(token: string): void {
    this.#entries.delete(token);
  }
}

export interface OwnerAlertsOptions {
  readonly messenger: SelfChatMessenger;
  readonly links: DisableLinks;
  readonly publicUrl: URL;
  readonly logger: Logger;
  readonly now?: () => number;
}

/**
 * Tells the owner in WhatsApp about each change that sends messages out or lets an app in, so
 * that a change the owner did not make is noticed and can be turned off with one tap. Alerts
 * are security messages: no client and no webhook can read them, or their Disable links.
 */
export class OwnerAlerts {
  readonly #messenger: SelfChatMessenger;
  readonly #links: DisableLinks;
  readonly #publicUrl: URL;
  readonly #logger: Logger;
  readonly #now: () => number;

  constructor(options: OwnerAlertsOptions) {
    this.#messenger = options.messenger;
    this.#links = options.links;
    this.#publicUrl = options.publicUrl;
    this.#logger = options.logger;
    this.#now = options.now ?? Date.now;
  }

  webhookChanged(change: WebhookChange): Promise<void> {
    const { webhook } = change;
    const host = hostOf(webhook.url);
    const chats = webhook.allChats ? "all" : `${webhook.chats.length} chosen`;
    const what = `Webhook ${change.kind} on *${change.accountName}*: "${webhook.name}" → host ${host}, chats: ${chats}.`;
    const disable =
      change.kind === "deleted"
        ? "It no longer receives messages."
        : `To pause it at once: ${this.#link({ kind: "webhook", webhookId: webhook.id, name: webhook.name })}`;
    return this.#send(
      [change.pinAccountId, webhook.accountId],
      `${what} At ${clock(this.#now())} UTC.\n${disable}`,
    );
  }

  clientApproved(approval: ClientApproval): Promise<void> {
    const { grant } = approval;
    const may = grant.level === "write" ? "read and send" : "only read";
    const which = grant.accounts === "all" ? "all accounts" : `${grant.accounts.length} account(s)`;
    const text = `App allowed: "${approval.clientName}" (${approval.redirectHost}), ${may}${grant.manage ? ", manage" : ""}; ${which}. At ${clock(this.#now())} UTC.\nTo revoke it at once: ${this.#link({ kind: "client", clientId: approval.clientId, name: approval.clientName })}`;
    return this.#send(
      [approval.pinAccountId, ...(grant.accounts === "all" ? [] : grant.accounts)],
      text,
    );
  }

  #link(target: DisableTarget): string {
    return new URL(`/disable/${this.#links.create(target)}`, this.#publicUrl).href;
  }

  /**
   * Sends to the first preferred account whose own chat is reachable, and otherwise to the
   * first reachable one. Never throws: an alert that cannot be sent is only logged.
   */
  async #send(preferred: ReadonlyArray<string | undefined>, text: string): Promise<void> {
    const reachable = this.#messenger.reachable().map((account) => account.accountId);
    const to =
      preferred.find((id): id is string => id !== undefined && reachable.includes(id)) ??
      reachable[0];
    if (to === undefined) {
      this.#logger.warn("owner_alert.no_account");
      return;
    }
    try {
      await this.#messenger.send(to, "alert", text);
      this.#logger.info("owner_alert.sent", { accountId: to });
    } catch {
      this.#logger.warn("owner_alert.failed", { accountId: to });
    }
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url.slice(0, 80);
  }
}

export type DisableHandler = (
  token: string,
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<void>;

export interface DisableHandlerOptions {
  readonly links: DisableLinks;
  /** Pauses the webhook; false when it no longer exists. */
  readonly pauseWebhook: (webhookId: string) => boolean;
  /** Takes every permission from the app. */
  readonly revokeClient: (clientId: string) => void;
  readonly logger: Logger;
}

function send(response: ServerResponse, status: number, html: string, isHead = false): void {
  response.writeHead(status, PAGE_HEADERS);
  response.end(isHead ? undefined : html);
}

function describe(target: DisableTarget): { title: string; button: string; done: string } {
  return target.kind === "webhook"
    ? {
        title: `Pause the webhook "${target.name}"?`,
        button: "Pause webhook",
        done: `The webhook "${target.name}" is paused. It sends nothing until it is turned on again.`,
      }
    : {
        title: `Revoke the app "${target.name}"?`,
        button: "Revoke app",
        done: `The app "${target.name}" can no longer use your WhatsApp. To use it again, connect it again.`,
      };
}

/**
 * Serves the Disable links of alerts. A GET only shows what the button does, so that a link
 * preview in WhatsApp turns nothing off; the button posts the form.
 */
export function createDisableHandler(options: DisableHandlerOptions): DisableHandler {
  const { links, logger } = options;
  return async (token, request, response) => {
    const isHead = request.method === "HEAD";
    const target = links.resolve(token);
    if (target === undefined) {
      send(
        response,
        404,
        page(
          "Not found",
          `<h1>This link no longer works</h1><p class="muted">It was used, it expired after 24 hours, or the server restarted. Your AI assistant or the owner pages can still turn things off.</p>`,
        ),
        isHead,
      );
      return;
    }
    const text = describe(target);
    if (request.method === "GET" || isHead) {
      send(
        response,
        200,
        page(
          text.title,
          `<h1>${escapeHtml(text.title)}</h1><p class="muted">From an alert in your WhatsApp. Only do this if you did not make the change, or no longer want it.</p><form method="post"><div class="actions"><button class="approve danger" type="submit">${escapeHtml(text.button)}</button></div></form>`,
        ),
        isHead,
      );
      return;
    }
    if (request.method !== "POST") {
      response.setHeader("allow", "GET, HEAD, POST");
      send(response, 405, page("Not allowed", "<h1>Not allowed</h1>"));
      return;
    }
    // The form has no fields; a body is read only to finish the request.
    await readSmallBody(request, 1024);
    links.revoke(token);
    if (target.kind === "webhook") {
      if (!options.pauseWebhook(target.webhookId)) {
        send(
          response,
          200,
          page(
            "Webhook gone",
            `<h1>This webhook no longer exists</h1><p class="muted">Nothing to pause.</p>`,
          ),
        );
        return;
      }
      logger.info("owner_alert.webhook_paused", { webhookId: target.webhookId });
    } else {
      options.revokeClient(target.clientId);
      logger.info("owner_alert.client_revoked", { clientId: target.clientId });
    }
    send(
      response,
      200,
      page(
        "Done",
        `<h1>Done</h1><div class="success" role="status">${escapeHtml(text.done)}</div>`,
      ),
    );
  };
}
