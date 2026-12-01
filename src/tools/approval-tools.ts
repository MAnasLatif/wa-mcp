import { z } from "zod";
import type { AccountManager } from "../accounts/account-manager.js";
import { AccountError, UnknownResultError } from "../accounts/errors.js";
import type {
  ApprovalResult,
  ApprovalStore,
  ApprovalSummary,
} from "../approvals/approval-store.js";
import type { Logger } from "../logging/logger.js";
import { type SendJournal, sendKey } from "../sending/send-journal.js";
import { existingChat, sendOnce } from "../sending/send-rules.js";
import type { ToolRegistration } from "../server/mcp-server.js";
import { accountId, chatId, messageId } from "./schemas.js";
import { jsonResult, runTool } from "./tool-result.js";

/** One approval reaches at most this many chats, so the owner can still read the list. */
export const MAX_RECIPIENTS = 20;

/** These tools only ask; the owner decides on a page that no client can use alone. */
const ASKS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

const APPROVAL_HELP =
  "Give the owner the approval_url. The owner approves on that page with the owner password, which no client knows; " +
  "the action then runs once, exactly as shown. Call wa_get_approval with the approval_id to see the result.";

export function registerApprovalTools(
  manager: AccountManager,
  store: ApprovalStore,
  journal: SendJournal,
  publicUrl: URL,
  logger: Logger,
): ToolRegistration {
  /** Stores the action and returns the link for the owner. */
  const ask = (summary: ApprovalSummary, run: () => Promise<ApprovalResult>) => {
    if (!store.isAvailable) {
      throw new AccountError(
        "This action needs the owner's approval, and approvals are off. The owner must set OWNER_PASSWORD on the server first.",
      );
    }
    const { id, token, expiresAt } = store.create(summary, run);
    return jsonResult({
      status: "waiting_for_owner",
      approval_id: id,
      approval_url: new URL(`/approve/${token}`, publicUrl).href,
      expires_at: expiresAt.toISOString(),
      next_step: APPROVAL_HELP,
    });
  };

  const accountName = (id: string) =>
    manager.list().find((account) => account.id === id)?.name ?? id;

  return (server) => {
    server.registerTool(
      "wa_delete_message",
      {
        title: "Delete a WhatsApp message",
        description:
          "Asks the owner to approve deleting a message, for everyone or only on this account. Nothing is deleted until the owner approves on the approval page.",
        inputSchema: z.strictObject({
          account_id: accountId,
          message_id: messageId,
          for_everyone: z
            .boolean()
            .default(false)
            .describe("True deletes it for everyone in the chat, when WhatsApp still allows it"),
        }),
        annotations: { ...ASKS, destructiveHint: true },
      },
      (input) =>
        runTool("wa_delete_message", logger, async () => {
          const message = await manager.port(input.account_id).getMessage(input.message_id);
          return ask(
            {
              title: input.for_everyone ? "Delete a message for everyone" : "Delete a message",
              account: accountName(input.account_id),
              details: [
                ["Chat", message.chatId],
                ["From", message.fromMe ? "This account" : message.from],
                ["Sent at", message.sentAt],
                ["Message", message.body === "" ? `(${message.type})` : message.body],
                ["Delete for", input.for_everyone ? "Everyone in the chat" : "This account only"],
              ],
            },
            async () => {
              await manager
                .port(input.account_id)
                .deleteMessage(input.message_id, input.for_everyone);
              return { status: "deleted" };
            },
          );
        }),
    );

    server.registerTool(
      "wa_send_to_new_chat",
      {
        title: "Send a WhatsApp message to a new number",
        description:
          "Asks the owner to approve a text message to a phone number that the account has no chat with. Nothing is sent until the owner approves on the approval page.",
        inputSchema: z.strictObject({
          account_id: accountId,
          phone_number: z
            .string()
            .regex(/^\+?[0-9][0-9 ()-]{5,23}$/, "Use digits, with the country code")
            .describe("Phone number with country code, for example +92 300 1234567"),
          text: z.string().min(1).max(4096).describe("The message, exactly as it should arrive"),
        }),
        annotations: ASKS,
      },
      (input) =>
        runTool("wa_send_to_new_chat", logger, async () => {
          const digits = input.phone_number.replace(/\D/g, "");
          const recipient = await manager.port(input.account_id).findNumber(digits);
          if (recipient === null) {
            throw new AccountError("This number does not use WhatsApp.");
          }
          return ask(
            {
              title: "Send a message to a new number",
              account: accountName(input.account_id),
              details: [
                ["To", `+${digits}`],
                ["Message", input.text],
              ],
            },
            async () => {
              const port = manager.port(input.account_id);
              const key = sendKey([input.account_id, recipient, input.text, undefined, undefined]);
              const sent = await sendOnce(port, journal, key, false, {
                chatId: recipient,
                text: input.text,
              });
              return { status: "sent", message_id: sent.id, chat_id: recipient };
            },
          );
        }),
    );

    server.registerTool(
      "wa_send_to_many",
      {
        title: "Send a WhatsApp message to several chats",
        description: `Asks the owner to approve the same text to 2 to ${MAX_RECIPIENTS} chats that the account already has. Nothing is sent until the owner approves on the approval page.`,
        inputSchema: z.strictObject({
          account_id: accountId,
          chat_ids: z
            .array(chatId)
            .min(2)
            .max(MAX_RECIPIENTS)
            .refine((ids) => new Set(ids).size === ids.length, "Name each chat once")
            .describe("IDs of the chats, as returned by wa_list_chats"),
          text: z.string().min(1).max(4096).describe("The message, exactly as it should arrive"),
        }),
        annotations: ASKS,
      },
      (input) =>
        runTool("wa_send_to_many", logger, async () => {
          const port = manager.port(input.account_id);
          const names: string[] = [];
          for (const id of input.chat_ids) {
            names.push(`${await existingChat(port, id)} (${id})`);
          }
          return ask(
            {
              title: `Send a message to ${input.chat_ids.length} chats`,
              account: accountName(input.account_id),
              details: [
                ["To", names.join("\n")],
                ["Message", input.text],
              ],
            },
            async () => {
              const current = manager.port(input.account_id);
              const results: Array<Record<string, string>> = [];
              // One after another, so that each result is known before the next send.
              for (const id of input.chat_ids) {
                const key = sendKey([input.account_id, id, input.text, undefined, undefined]);
                try {
                  const sent = await sendOnce(current, journal, key, false, {
                    chatId: id,
                    text: input.text,
                  });
                  results.push({ chat_id: id, status: "sent", message_id: sent.id });
                } catch (error) {
                  results.push({
                    chat_id: id,
                    status: error instanceof UnknownResultError ? "unknown" : "not_sent",
                    reason: error instanceof AccountError ? error.message : "The send failed.",
                  });
                }
              }
              return { results };
            },
          );
        }),
    );

    server.registerTool(
      "wa_remove_account",
      {
        title: "Remove a WhatsApp account",
        description:
          "Asks the owner to approve removing an account. It is then signed out of WhatsApp, its session is deleted, and it leaves the list. Signing in again needs a new account and a new QR code.",
        inputSchema: z.strictObject({ account_id: accountId }),
        annotations: { ...ASKS, destructiveHint: true },
      },
      (input) =>
        runTool("wa_remove_account", logger, () => {
          const account = manager.list().find((candidate) => candidate.id === input.account_id);
          if (account === undefined) {
            throw new AccountError(
              "There is no account with this ID. List the accounts to see the IDs.",
            );
          }
          return ask(
            {
              title: "Remove a WhatsApp account",
              account: account.name,
              details: [
                ["Account ID", account.id],
                ["Status", account.status],
                [
                  "What happens",
                  account.status === "connected"
                    ? "The account is signed out of WhatsApp, its session is deleted from the server, and it leaves the list."
                    : "Its session is deleted from the server and it leaves the list. It is not connected, so remove it on the phone under Linked devices too.",
                ],
              ],
            },
            async () => {
              await manager.remove(input.account_id);
              return { status: "removed", account_id: input.account_id };
            },
          );
        }),
    );

    server.registerTool(
      "wa_get_approval",
      {
        title: "Get the state of an approval",
        description:
          "Says whether the owner approved, declined or let an approval expire, and returns the result once it ran.",
        inputSchema: z.strictObject({
          approval_id: z
            .string()
            .regex(/^apr_[0-9a-f]{16}$/, "Use an approval_id as returned by the asking tool"),
        }),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      (input) =>
        runTool("wa_get_approval", logger, () => {
          const status = store.status(input.approval_id);
          if (status === undefined) {
            throw new AccountError(
              "There is no approval with this ID. It may be older than the server's last restart.",
            );
          }
          return jsonResult({
            approval_id: status.id,
            state: status.state,
            title: status.title,
            expires_at: status.expiresAt,
            ...(status.result === undefined ? {} : { result: status.result }),
          });
        }),
    );
  };
}
