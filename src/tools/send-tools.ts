import { z } from "zod";
import type { AccountManager } from "../accounts/account-manager.js";
import { AccountError } from "../accounts/errors.js";
import type { ChatChanges } from "../accounts/whatsapp-port.js";
import type { Logger } from "../logging/logger.js";
import { safeFileName } from "../media/media-response.js";
import type { ApprovedContacts } from "../sending/approved-contacts.js";
import { mentionsFor } from "../sending/mentions.js";
import { type SendJournal, sendKey } from "../sending/send-journal.js";
import { existingChat, sendOnce } from "../sending/send-rules.js";
import type { ToolRegistration } from "../server/mcp-server.js";
import { accountId, chatId, contactId, messageId } from "./schemas.js";
import { jsonResult, runTool } from "./tool-result.js";

/** WhatsApp sends ordinary files up to 16 MB. */
export const MAX_FILE_BYTES = 16 * 1024 * 1024;

/** Every tool here changes something, so clients ask the owner before it runs. */
const SENDS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

const CHANGES = { ...SENDS, idempotentHint: true } as const;

const text = z.string().min(1).max(4096);
const allowRepeat = z
  .boolean()
  .default(false)
  .describe("Send again even though the same message went to the same chat in the last 10 minutes");
const replyTo = messageId.optional().describe("ID of a message in the same chat to reply to");

/** Base64 as Buffer.from would read it, which otherwise silently skips other characters. */
const base64 = z
  .string()
  .max(Math.ceil(MAX_FILE_BYTES / 3) * 4)
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/, "Use base64");

export function registerSendTools(
  manager: AccountManager,
  journal: SendJournal,
  contacts: ApprovedContacts,
  logger: Logger,
): ToolRegistration {
  return (server) => {
    server.registerTool(
      "wa_send_message",
      {
        title: "Send a WhatsApp message",
        description:
          "Sends a text message to a chat that the account already has, optionally as a reply. " +
          "To tag people, write @<number> in the text and list them in mentions. " +
          "In a group, @<number> of a member is tagged even without mentions. " +
          "Before calling, show the owner the account, the chat and the exact text. " +
          "The same text to the same chat is refused for 10 minutes unless allow_repeat is true.",
        inputSchema: z.strictObject({
          account_id: accountId,
          chat_id: chatId,
          text: text.describe("The message, exactly as it should arrive"),
          reply_to_message_id: replyTo,
          mentions: z
            .array(contactId)
            .max(50)
            .optional()
            .describe(
              "Contact IDs to tag, e.g. 923001234567@c.us. The text must also contain @<number> for each one.",
            ),
          allow_repeat: allowRepeat,
        }),
        annotations: SENDS,
      },
      (input) =>
        runTool("wa_send_message", logger, async () => {
          const port = manager.port(input.account_id);
          const chatName = await existingChat(
            port,
            input.chat_id,
            contacts.labelOf(input.account_id, input.chat_id),
          );
          const mentions = await mentionsFor(
            port,
            logger,
            input.chat_id,
            input.text,
            input.mentions,
          );
          const key = sendKey([
            input.account_id,
            input.chat_id,
            input.text,
            undefined,
            input.reply_to_message_id,
            // Only when there are tags, so that keys of untagged messages stay as they were.
            ...(mentions === undefined ? [] : [mentions.join(",")]),
          ]);
          const sent = await sendOnce(port, journal, key, input.allow_repeat, {
            chatId: input.chat_id,
            text: input.text,
            ...(input.reply_to_message_id === undefined
              ? {}
              : { replyTo: input.reply_to_message_id }),
            ...(mentions === undefined ? {} : { mentions }),
          });
          return jsonResult({
            status: "sent",
            message_id: sent.id,
            sent_at: sent.sentAt,
            chat: { id: input.chat_id, name: chatName },
          });
        }),
    );

    server.registerTool(
      "wa_send_file",
      {
        title: "Send a file on WhatsApp",
        description:
          "Sends an image, video, audio, document or sticker, up to 16 MB, to a chat that the account already has. " +
          "Give the file as base64. Before calling, show the owner the account, the chat, the file and the caption.",
        inputSchema: z.strictObject({
          account_id: accountId,
          chat_id: chatId,
          file_base64: base64.describe("The file, encoded as base64"),
          mime_type: z
            .string()
            .regex(/^[\w.+-]+\/[\w.+-]+$/, "Use a MIME type such as image/jpeg")
            .max(100)
            .describe("Type of the file, such as image/jpeg or application/pdf"),
          file_name: z.string().max(200).optional().describe("Name that the recipient sees"),
          caption: text.optional().describe("Text shown with the file"),
          send_as: z
            .enum(["auto", "document", "voice_note", "sticker"])
            .default("auto")
            .describe("auto lets WhatsApp choose by the type"),
          reply_to_message_id: replyTo,
          allow_repeat: allowRepeat,
        }),
        annotations: SENDS,
      },
      (input) =>
        runTool("wa_send_file", logger, async () => {
          const data = Buffer.from(input.file_base64, "base64");
          if (data.length === 0 || data.length > MAX_FILE_BYTES) {
            throw new AccountError("The file must have 1 byte to 16 MB.");
          }
          const port = manager.port(input.account_id);
          const chatName = await existingChat(
            port,
            input.chat_id,
            contacts.labelOf(input.account_id, input.chat_id),
          );
          const key = sendKey([
            input.account_id,
            input.chat_id,
            input.caption,
            data,
            input.reply_to_message_id,
          ]);
          const sent = await sendOnce(port, journal, key, input.allow_repeat, {
            chatId: input.chat_id,
            ...(input.caption === undefined ? {} : { text: input.caption }),
            file: {
              data,
              mimeType: input.mime_type,
              fileName: input.file_name === undefined ? null : safeFileName(input.file_name),
              sendAs: input.send_as,
            },
            ...(input.reply_to_message_id === undefined
              ? {}
              : { replyTo: input.reply_to_message_id }),
          });
          return jsonResult({
            status: "sent",
            message_id: sent.id,
            sent_at: sent.sentAt,
            chat: { id: input.chat_id, name: chatName },
            size: data.length,
          });
        }),
    );

    server.registerTool(
      "wa_react_to_message",
      {
        title: "React to a WhatsApp message",
        description:
          "Reacts to a message with one emoji, or removes the reaction with an empty emoji.",
        inputSchema: z.strictObject({
          account_id: accountId,
          message_id: messageId,
          emoji: z.string().max(16).describe("One emoji, or empty to remove the reaction"),
        }),
        annotations: CHANGES,
      },
      (input) =>
        runTool("wa_react_to_message", logger, async () => {
          await manager.port(input.account_id).react(input.message_id, input.emoji);
          return jsonResult({ status: input.emoji === "" ? "removed" : "reacted" });
        }),
    );

    server.registerTool(
      "wa_edit_message",
      {
        title: "Edit a WhatsApp message",
        description:
          "Replaces the text of one of the account's own messages. WhatsApp allows this for 15 minutes after sending. Show the owner the old and the new text first.",
        inputSchema: z.strictObject({
          account_id: accountId,
          message_id: messageId,
          text: text.describe("The new text"),
        }),
        // The old text is gone afterwards.
        annotations: { ...CHANGES, destructiveHint: true },
      },
      (input) =>
        runTool("wa_edit_message", logger, async () => {
          await manager.port(input.account_id).editMessage(input.message_id, input.text);
          return jsonResult({ status: "edited" });
        }),
    );

    server.registerTool(
      "wa_forward_message",
      {
        title: "Forward a WhatsApp message",
        description:
          "Forwards one message to one chat that the account already has. Show the owner the message and the chat first.",
        inputSchema: z.strictObject({
          account_id: accountId,
          message_id: messageId,
          to_chat_id: chatId.describe("ID of the chat that receives the message"),
        }),
        annotations: SENDS,
      },
      (input) =>
        runTool("wa_forward_message", logger, async () => {
          const port = manager.port(input.account_id);
          const chatName = await existingChat(
            port,
            input.to_chat_id,
            contacts.labelOf(input.account_id, input.to_chat_id),
          );
          await port.forwardMessage(input.message_id, input.to_chat_id);
          return jsonResult({
            status: "forwarded",
            chat: { id: input.to_chat_id, name: chatName },
          });
        }),
    );

    server.registerTool(
      "wa_star_message",
      {
        title: "Star a WhatsApp message",
        description: "Stars or unstars a message.",
        inputSchema: z.strictObject({
          account_id: accountId,
          message_id: messageId,
          starred: z.boolean().describe("True stars the message, false removes the star"),
        }),
        annotations: CHANGES,
      },
      (input) =>
        runTool("wa_star_message", logger, async () => {
          await manager.port(input.account_id).starMessage(input.message_id, input.starred);
          return jsonResult({ status: input.starred ? "starred" : "unstarred" });
        }),
    );

    server.registerTool(
      "wa_update_chat",
      {
        title: "Change a WhatsApp chat",
        description:
          "Archives, pins, mutes or marks a chat as read or unread. Fields that are left out stay as they are.",
        inputSchema: z.strictObject({
          account_id: accountId,
          chat_id: chatId,
          archived: z.boolean().optional(),
          pinned: z.boolean().optional(),
          muted: z.boolean().optional().describe("True mutes until unmuted"),
          read: z.boolean().optional().describe("True marks as read, false as unread"),
        }),
        annotations: CHANGES,
      },
      (input) =>
        runTool("wa_update_chat", logger, async () => {
          const changes: ChatChanges = {
            ...(input.archived === undefined ? {} : { archived: input.archived }),
            ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
            ...(input.muted === undefined ? {} : { muted: input.muted }),
            ...(input.read === undefined ? {} : { read: input.read }),
          };
          if (Object.keys(changes).length === 0) {
            throw new AccountError("Name at least one change: archived, pinned, muted or read.");
          }
          const chat = await manager.port(input.account_id).updateChat(input.chat_id, changes);
          return jsonResult({ status: "changed", chat });
        }),
    );
  };
}
