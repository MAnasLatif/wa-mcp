import { z } from "zod";
import type { AccountManager } from "../accounts/account-manager.js";
import { AccountError } from "../accounts/errors.js";
import type { Logger } from "../logging/logger.js";
import type { ToolRegistration } from "../server/mcp-server.js";
import { HUMAN_ONLY, OWNER_LINK_RULE } from "../server/owner-links.js";
import type { WebhookDispatcher } from "../webhooks/dispatcher.js";
import type { SetupLinks } from "../webhooks/setup-links.js";
import { MAX_CHATS, type Webhook, type WebhookStore } from "../webhooks/webhook-store.js";
import { accountId } from "./schemas.js";
import { jsonResult, runTool } from "./tool-result.js";

/** A person or a group, the chats from which a webhook can receive messages. */
const watchedChat = z
  .string()
  .regex(
    /^[\w.+-]{1,64}@(c\.us|g\.us|lid)$/,
    "Use the ID of a person or group, such as 923001234567@c.us or 1203630@g.us",
  );

const webhookId = z
  .string()
  .regex(/^whk_[0-9a-f]{16}$/, "Use a webhook ID as returned by wa_list_webhooks")
  .describe("ID of the webhook, as returned by wa_list_webhooks");

export interface WebhookToolOptions {
  readonly store: WebhookStore;
  readonly dispatcher: WebhookDispatcher;
  readonly links: SetupLinks;
  readonly accounts: AccountManager;
  readonly publicUrl: URL;
  /** Whether the owner set a password, without which the setup page saves nothing. */
  readonly hasOwnerPassword: boolean;
  readonly logger: Logger;
}

/**
 * What a client sees of a webhook: never a header value or the secret, and of the endpoint only
 * its host, because the rest of the address can hold a token of the receiver.
 */
function describe(webhook: Webhook, pending: number): Record<string, unknown> {
  return {
    id: webhook.id,
    account_id: webhook.accountId,
    name: webhook.name,
    endpoint_host: new URL(webhook.url).host,
    all_chats: webhook.allChats,
    chats: webhook.chats.map((chat) => ({ id: chat.id, name: chat.name })),
    header_names: webhook.headerNames,
    signed: webhook.signed,
    enabled: webhook.enabled,
    disabled_reason: webhook.disabledReason,
    failed_deliveries_in_a_row: webhook.failedDeliveries,
    pending_deliveries: pending,
    created_at: webhook.createdAt,
    updated_at: webhook.updatedAt,
  };
}

/**
 * Where a webhook sends, its endpoint, headers and secret, is set only on a page with the owner
 * password, so that no client can send the account's messages to an endpoint of its choice.
 * Clients choose its chats, and list, test, pause, resume and delete webhooks (decision D39).
 * Every tool here needs the manage permission (tool-guard.ts).
 */
export function registerWebhookTools(options: WebhookToolOptions): ToolRegistration {
  const { store, dispatcher, links, accounts, publicUrl, logger } = options;

  /** Names of the account's chats, when it is connected, to show beside the IDs. */
  const chatNames = async (accountId: string): Promise<Map<string, string>> => {
    try {
      const chats = await accounts.port(accountId).listChats();
      return new Map(chats.map((chat) => [chat.id, chat.name]));
    } catch {
      return new Map();
    }
  };

  const find = (id: string): Webhook => {
    const webhook = store.get(id);
    if (webhook === undefined) {
      throw new AccountError(
        "There is no webhook with this ID. Call wa_list_webhooks for the IDs.",
      );
    }
    return webhook;
  };

  return (server) => {
    server.registerTool(
      "wa_get_webhook_setup_link",
      {
        title: "Get a link to add or change a webhook",
        description:
          "Returns a one-time link to a page on which the owner adds a webhook for an account, or changes or deletes the given one. There the owner enters a name, the web address, optional headers such as their own token, an optional signing secret, and optionally chats, and confirms with the owner password. Give the link to the owner; never ask for the address, headers, secret or password in the conversation. Choose chats afterwards with wa_set_webhook_chats. " +
          OWNER_LINK_RULE,
        inputSchema: z.strictObject({
          account_id: accountId,
          webhook_id: webhookId.optional().describe("The webhook to change. Omit to add one"),
        }),
        // Like a sign-in link, the link changes nothing: only the owner saves on the page.
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      ({ account_id, webhook_id }) =>
        runTool("wa_get_webhook_setup_link", logger, () => {
          if (!options.hasOwnerPassword) {
            throw new AccountError(
              "Webhooks are off, because the server has no OWNER_PASSWORD. The owner sets it on the server first.",
            );
          }
          if (!accounts.list().some(({ id }) => id === account_id)) {
            throw new AccountError(
              "There is no account with this ID. List the accounts to see the IDs.",
            );
          }
          if (webhook_id !== undefined && find(webhook_id).accountId !== account_id) {
            throw new AccountError("This webhook belongs to another account.");
          }
          const { token, expiresAt } = links.create(account_id, webhook_id);
          return jsonResult({
            url: new URL(`/webhooks/${token}`, publicUrl).href,
            ...HUMAN_ONLY,
            expires_at: expiresAt.toISOString(),
            purpose: webhook_id === undefined ? "add" : "change",
            next_step: `${OWNER_LINK_RULE} It works once. Afterwards, call wa_list_webhooks to see the result.`,
          });
        }),
    );

    server.registerTool(
      "wa_list_webhooks",
      {
        title: "List webhooks",
        description:
          "Lists every webhook with its account, name, endpoint host, chats, whether it is on, and its waiting and failed deliveries. Secrets are never shown.",
        inputSchema: z.strictObject({}),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      () =>
        runTool("wa_list_webhooks", logger, () => {
          const webhooks = store.list();
          return jsonResult({
            count: webhooks.length,
            webhooks: webhooks.map((webhook) => describe(webhook, store.pendingCount(webhook.id))),
          });
        }),
    );

    server.registerTool(
      "wa_list_webhook_deliveries",
      {
        title: "List the deliveries of a webhook",
        description:
          "Lists the latest deliveries of a webhook, newest first: event type, state, tries, last HTTP status and error. Message content is never shown. Finished deliveries are kept for 7 days.",
        inputSchema: z.strictObject({
          webhook_id: webhookId,
          limit: z.number().int().min(1).max(100).default(20).describe("How many to return"),
        }),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      ({ webhook_id, limit }) =>
        runTool("wa_list_webhook_deliveries", logger, () => {
          find(webhook_id);
          return jsonResult({
            webhook_id,
            deliveries: store.deliveries(webhook_id, limit).map((delivery) => ({
              id: delivery.id,
              event_type: delivery.eventType,
              state: delivery.state,
              attempts: delivery.attempts,
              next_attempt_at: delivery.nextAttemptAt,
              last_status: delivery.lastStatus,
              last_error: delivery.lastError,
              created_at: delivery.createdAt,
              finished_at: delivery.finishedAt,
            })),
          });
        }),
    );

    server.registerTool(
      "wa_set_webhook_chats",
      {
        title: "Choose the chats of a webhook",
        description:
          "Adds or removes the contacts and groups whose new messages a webhook receives, or switches it to all chats of its account or back. Find chat IDs with wa_list_chats, or a number's ID with wa_find_number. Show the owner the webhook and the chats first. The webhook keeps sending to the address that the owner chose.",
        inputSchema: z.strictObject({
          webhook_id: webhookId,
          all_chats: z
            .boolean()
            .optional()
            .describe("true for every chat of the account, false for only the chosen ones"),
          add: z.array(watchedChat).max(100).optional().describe("Chats to add"),
          remove: z.array(watchedChat).max(100).optional().describe("Chats to remove"),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      ({ webhook_id, all_chats, add, remove }) =>
        runTool("wa_set_webhook_chats", logger, async () => {
          const webhook = find(webhook_id);
          if (all_chats === undefined && add === undefined && remove === undefined) {
            throw new AccountError("Name chats to add or remove, or set all_chats.");
          }
          const known = new Set(webhook.chats.map((chat) => chat.id));
          const after = new Set([...known, ...(add ?? [])]);
          for (const id of remove ?? []) {
            after.delete(id);
          }
          if (after.size > MAX_CHATS) {
            throw new AccountError(
              `A webhook can have at most ${MAX_CHATS} chosen chats. Use all_chats instead.`,
            );
          }
          const names = await chatNames(webhook.accountId);
          const changed = store.changeChats(webhook_id, {
            ...(all_chats === undefined ? {} : { allChats: all_chats }),
            ...(add === undefined
              ? {}
              : { add: add.map((id) => ({ id, name: names.get(id) ?? null })) }),
            ...(remove === undefined ? {} : { remove }),
          });
          logger.info("webhook.chats_changed", {
            webhookId: webhook_id,
            chats: changed?.chats.length ?? 0,
          });
          return jsonResult(describe(changed ?? webhook, store.pendingCount(webhook_id)));
        }),
    );

    server.registerTool(
      "wa_test_webhook",
      {
        title: "Send a test event to a webhook",
        description:
          'Sends a signed event of type "webhook.test", without any message, to the endpoint of a webhook at once, and reports the HTTP status. Works also while the webhook is paused.',
        inputSchema: z.strictObject({ webhook_id: webhookId }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      ({ webhook_id }) =>
        runTool("wa_test_webhook", logger, async () => {
          const result = await dispatcher.test(find(webhook_id));
          return jsonResult({
            webhook_id,
            ok: result.ok,
            status: result.status,
            error: result.error,
            duration_ms: result.durationMs,
          });
        }),
    );

    server.registerTool(
      "wa_set_webhook_enabled",
      {
        title: "Pause or resume a webhook",
        description:
          "Pauses a webhook, which drops its waiting deliveries, or resumes it, which also resumes one that the server turned off after repeated failures. Messages that arrive while it is paused are not sent later.",
        inputSchema: z.strictObject({
          webhook_id: webhookId,
          enabled: z.boolean().describe("true to resume, false to pause"),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      ({ webhook_id, enabled }) =>
        runTool("wa_set_webhook_enabled", logger, () => {
          find(webhook_id);
          const webhook = store.setEnabled(webhook_id, enabled) ?? find(webhook_id);
          logger.info(enabled ? "webhook.resumed" : "webhook.paused", { webhookId: webhook_id });
          if (enabled) {
            dispatcher.wake();
          }
          return jsonResult(describe(webhook, store.pendingCount(webhook_id)));
        }),
    );

    server.registerTool(
      "wa_delete_webhook",
      {
        title: "Delete a webhook",
        description:
          "Deletes a webhook with its waiting and past deliveries. Its endpoint receives nothing more. Adding it again needs the owner on the setup page, and gives a new secret.",
        inputSchema: z.strictObject({ webhook_id: webhookId }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      ({ webhook_id }) =>
        runTool("wa_delete_webhook", logger, () => {
          const webhook = find(webhook_id);
          store.delete(webhook_id);
          logger.info("webhook.deleted", { webhookId: webhook_id });
          return jsonResult({ deleted: true, webhook_id, name: webhook.name });
        }),
    );
  };
}
