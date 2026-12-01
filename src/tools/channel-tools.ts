import { z } from "zod";
import type { AccountManager } from "../accounts/account-manager.js";
import { AccountError, UnknownResultError } from "../accounts/errors.js";
import type { ApprovalStore } from "../approvals/approval-store.js";
import type { Logger } from "../logging/logger.js";
import { type SendJournal, sendKey } from "../sending/send-journal.js";
import { sendOnce } from "../sending/send-rules.js";
import type { ToolRegistration } from "../server/mcp-server.js";
import { ASKS, createAsk } from "./approval-request.js";
import { picture } from "./group-tools.js";
import { UNTRUSTED_NOTICE } from "./read-tools.js";
import { accountId, chatId, contactId, messageId } from "./schemas.js";
import { jsonResult, runTool } from "./tool-result.js";

const READS = { readOnlyHint: true, openWorldHint: true } as const;

const CHANGES = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

/** WhatsApp's own chat for status updates. */
const STATUS_CHAT = "status@broadcast";

const channelId = z
  .string()
  .regex(/^[\w.+-]{1,64}@newsletter$/, "Use a channel ID as returned by wa_list_channels")
  .describe("ID of the channel, as returned by wa_list_channels");

const channelInvite = z
  .string()
  .regex(
    /^(?:https:\/\/whatsapp\.com\/channel\/)?[A-Za-z0-9]{10,40}$/,
    "Use a channel link or code",
  )
  .transform((value) => value.replace("https://whatsapp.com/channel/", ""))
  .describe("Channel code, or the whole link https://whatsapp.com/channel/<code>");

const text = z.string().min(1).max(4096).describe("The text, exactly as it should appear");

/** Channel admin actions that change who controls a channel need the owner. */
const ADMIN_TITLES: Readonly<Record<string, string>> = {
  invite: "Invite a channel admin",
  revoke_invite: "Revoke a channel admin invitation",
  demote: "Remove a channel admin",
  transfer: "Hand a channel over to another owner",
  delete: "Delete a channel",
};

/** Channels, status updates, chat deletion and business notes. */
export function registerChannelTools(
  manager: AccountManager,
  store: ApprovalStore,
  journal: SendJournal,
  publicUrl: URL,
  logger: Logger,
): ToolRegistration {
  const ask = createAsk(store, publicUrl);
  const accountName = (id: string) =>
    manager.list().find((account) => account.id === id)?.name ?? id;

  /** Posts once, with the same journal as messages, so a repeat or unknown result is caught. */
  const post = async (account: string, target: string, content: string) => {
    const key = sendKey([account, target, content, undefined, undefined]);
    try {
      const sent = await sendOnce(manager.port(account), journal, key, false, {
        chatId: target,
        text: content,
      });
      return { status: "posted", message_id: sent.id };
    } catch (error) {
      if (error instanceof UnknownResultError) {
        return { status: "unknown", reason: error.message };
      }
      throw error;
    }
  };

  return (server) => {
    server.registerTool(
      "wa_list_channels",
      {
        title: "List WhatsApp channels",
        description:
          "Lists the channels that the account follows, or searches all channels by name. Read their posts with wa_read_messages.",
        inputSchema: z.strictObject({
          account_id: accountId,
          query: z.string().trim().min(1).max(100).optional().describe("Search all channels"),
        }),
        annotations: READS,
      },
      (input) =>
        runTool("wa_list_channels", logger, async () =>
          jsonResult({
            notice: UNTRUSTED_NOTICE,
            channels: [...(await manager.port(input.account_id).listChannels(input.query))],
          }),
        ),
    );

    server.registerTool(
      "wa_get_channel_by_invite",
      {
        title: "Look up a WhatsApp channel link",
        description: "Says which channel a channel link leads to.",
        inputSchema: z.strictObject({ account_id: accountId, invite_code: channelInvite }),
        annotations: READS,
      },
      (input) =>
        runTool("wa_get_channel_by_invite", logger, async () =>
          jsonResult({
            notice: UNTRUSTED_NOTICE,
            channel: await manager.port(input.account_id).getChannelByInvite(input.invite_code),
          }),
        ),
    );

    server.registerTool(
      "wa_get_customer_note",
      {
        title: "Get a WhatsApp Business customer note",
        description: "Returns the note that a WhatsApp Business account keeps about a customer.",
        inputSchema: z.strictObject({ account_id: accountId, chat_id: chatId }),
        annotations: READS,
      },
      (input) =>
        runTool("wa_get_customer_note", logger, async () =>
          jsonResult({ note: await manager.port(input.account_id).getCustomerNote(input.chat_id) }),
        ),
    );

    server.registerTool(
      "wa_set_customer_note",
      {
        title: "Write a WhatsApp Business customer note",
        description:
          "Writes or replaces the note that a WhatsApp Business account keeps about a customer.",
        inputSchema: z.strictObject({
          account_id: accountId,
          chat_id: chatId,
          note: z.string().max(1000),
        }),
        annotations: CHANGES,
      },
      (input) =>
        runTool("wa_set_customer_note", logger, async () => {
          await manager.port(input.account_id).setCustomerNote(input.chat_id, input.note);
          return jsonResult({ status: "saved" });
        }),
    );

    server.registerTool(
      "wa_follow_channel",
      {
        title: "Follow a WhatsApp channel",
        description: "Follows or stops following a channel.",
        inputSchema: z.strictObject({
          account_id: accountId,
          channel_id: channelId,
          follow: z.boolean(),
        }),
        annotations: CHANGES,
      },
      (input) =>
        runTool("wa_follow_channel", logger, async () => {
          await manager.port(input.account_id).followChannel(input.channel_id, input.follow);
          return jsonResult({ status: input.follow ? "following" : "not_following" });
        }),
    );

    server.registerTool(
      "wa_create_channel",
      {
        title: "Create a WhatsApp channel",
        description: "Creates a channel owned by the account. It has no followers yet.",
        inputSchema: z.strictObject({
          account_id: accountId,
          name: z.string().min(1).max(100),
          description: z.string().max(2048).optional(),
        }),
        annotations: { ...CHANGES, idempotentHint: false },
      },
      (input) =>
        runTool("wa_create_channel", logger, async () => {
          const created = await manager
            .port(input.account_id)
            .createChannel(input.name, input.description);
          return jsonResult({
            status: "created",
            channel_id: created.channelId,
            invite_link: created.inviteLink,
          });
        }),
    );

    server.registerTool(
      "wa_update_channel",
      {
        title: "Change a WhatsApp channel",
        description:
          "Changes the name, the description, the picture or the allowed reactions of a channel that the account manages. Give a picture as base64.",
        inputSchema: z.strictObject({
          account_id: accountId,
          channel_id: channelId,
          name: z.string().min(1).max(100).optional(),
          description: z.string().max(2048).optional(),
          image_base64: z
            .string()
            .max(22_400_000)
            .optional()
            .describe("The new picture, as base64"),
          mime_type: z.enum(["image/jpeg", "image/png"]).optional(),
          reactions: z
            .enum(["none", "basic", "all"])
            .optional()
            .describe("Reactions that followers may use: none, the six basic ones, or all"),
        }),
        annotations: CHANGES,
      },
      (input) =>
        runTool("wa_update_channel", logger, async () => {
          const image = picture(input.image_base64, input.mime_type);
          if (
            input.name === undefined &&
            input.description === undefined &&
            image === null &&
            input.reactions === undefined
          ) {
            throw new AccountError(
              "Name at least one change: name, description, image_base64 or reactions.",
            );
          }
          await manager.port(input.account_id).updateChannel(input.channel_id, {
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.description === undefined ? {} : { description: input.description }),
            ...(image === null ? {} : { picture: image }),
            ...(input.reactions === undefined ? {} : { reactions: input.reactions }),
          });
          return jsonResult({ status: "changed" });
        }),
    );

    server.registerTool(
      "wa_manage_channel",
      {
        title: "Manage a WhatsApp channel",
        description:
          "Accepts an invitation to be a channel admin at once. Inviting, revoking or removing an admin, handing the channel over and deleting it ask the owner to approve first.",
        inputSchema: z.strictObject({
          account_id: accountId,
          channel_id: channelId,
          action: z.enum(["accept", "invite", "revoke_invite", "demote", "transfer", "delete"]),
          contact_id: contactId
            .optional()
            .describe("The contact, for every action but accept and delete"),
        }),
        annotations: { ...ASKS, destructiveHint: true },
      },
      (input) =>
        runTool("wa_manage_channel", logger, async () => {
          const port = manager.port(input.account_id);
          const run = async () => {
            const current = manager.port(input.account_id);
            if (input.action === "delete") {
              await current.deleteChannel(input.channel_id);
            } else {
              await current.manageChannelAdmin(
                input.channel_id,
                input.action,
                input.contact_id ?? null,
              );
            }
            return { status: "done", action: input.action };
          };
          if (input.action === "accept") {
            await port.manageChannelAdmin(input.channel_id, "accept", null);
            return jsonResult({ status: "done", action: "accept" });
          }
          if (input.action !== "delete" && input.contact_id === undefined) {
            throw new AccountError("Name the contact_id for this action.");
          }
          return ask(
            {
              title: ADMIN_TITLES[input.action] ?? input.action,
              account: accountName(input.account_id),
              details: [
                ["Channel", input.channel_id],
                ...(input.contact_id === undefined
                  ? []
                  : ([["Contact", input.contact_id]] as const)),
              ],
            },
            run,
          );
        }),
    );

    server.registerTool(
      "wa_post_status",
      {
        title: "Post a WhatsApp status",
        description:
          "Asks the owner to approve a text status, because all contacts may see it. Nothing is posted until then.",
        inputSchema: z.strictObject({ account_id: accountId, text }),
        annotations: ASKS,
      },
      (input) =>
        runTool("wa_post_status", logger, () =>
          ask(
            {
              title: "Post a status",
              account: accountName(input.account_id),
              details: [
                ["Seen by", "Contacts allowed by the status privacy settings"],
                ["Text", input.text],
              ],
            },
            () => post(input.account_id, STATUS_CHAT, input.text),
          ),
        ),
    );

    server.registerTool(
      "wa_post_to_channel",
      {
        title: "Post to a WhatsApp channel",
        description:
          "Asks the owner to approve a post to a channel that the account manages, because all followers see it. Nothing is posted until then.",
        inputSchema: z.strictObject({ account_id: accountId, channel_id: channelId, text }),
        annotations: ASKS,
      },
      (input) =>
        runTool("wa_post_to_channel", logger, () =>
          ask(
            {
              title: "Post to a channel",
              account: accountName(input.account_id),
              details: [
                ["Channel", input.channel_id],
                ["Text", input.text],
              ],
            },
            () => post(input.account_id, input.channel_id, input.text),
          ),
        ),
    );

    server.registerTool(
      "wa_delete_status",
      {
        title: "Delete a WhatsApp status",
        description: "Asks the owner to approve deleting one of the account's own status updates.",
        inputSchema: z.strictObject({ account_id: accountId, message_id: messageId }),
        annotations: { ...ASKS, destructiveHint: true },
      },
      (input) =>
        runTool("wa_delete_status", logger, () =>
          ask(
            {
              title: "Delete a status",
              account: accountName(input.account_id),
              details: [["Status", input.message_id]],
            },
            async () => {
              await manager.port(input.account_id).deleteStatus(input.message_id);
              return { status: "deleted" };
            },
          ),
        ),
    );

    server.registerTool(
      "wa_delete_chat",
      {
        title: "Delete or clear a WhatsApp chat",
        description:
          "Asks the owner to approve deleting a chat from the account, or only clearing its messages. Nothing changes until then.",
        inputSchema: z.strictObject({
          account_id: accountId,
          chat_id: chatId,
          clear_only: z
            .boolean()
            .default(false)
            .describe("Keep the chat and delete only its messages"),
        }),
        annotations: { ...ASKS, destructiveHint: true },
      },
      (input) =>
        runTool("wa_delete_chat", logger, async () => {
          const chat = await manager.port(input.account_id).getChat(input.chat_id);
          return ask(
            {
              title: input.clear_only ? "Clear the messages of a chat" : "Delete a chat",
              account: accountName(input.account_id),
              details: [
                ["Chat", `${chat.name} (${chat.id})`],
                [
                  "What happens",
                  input.clear_only
                    ? "Every message of the chat is deleted on this account. Others keep theirs."
                    : "The chat and its messages are deleted on this account. Others keep theirs.",
                ],
              ],
            },
            async () => {
              await manager.port(input.account_id).deleteChat(input.chat_id, input.clear_only);
              return { status: input.clear_only ? "cleared" : "deleted" };
            },
          );
        }),
    );
  };
}
