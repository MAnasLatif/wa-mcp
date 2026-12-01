import { z } from "zod";
import type { AccountManager } from "../accounts/account-manager.js";
import type { Logger } from "../logging/logger.js";
import type { ToolRegistration } from "../server/mcp-server.js";
import { UNTRUSTED_NOTICE } from "./read-tools.js";
import { accountId, chatId, contactId, messageId } from "./schemas.js";
import { jsonResult, runTool } from "./tool-result.js";

const READ_ANNOTATIONS = { readOnlyHint: true, openWorldHint: true } as const;

/** Reads what the basic reading tools leave out: details, pictures, pins, statuses, labels. */
export function registerDetailTools(manager: AccountManager, logger: Logger): ToolRegistration {
  return (server) => {
    server.registerTool(
      "wa_get_message_details",
      {
        title: "Get the details of a WhatsApp message",
        description:
          "Returns a message with its reactions, the message it replies to, the votes of a poll, and for the account's own messages who received, read or played it.",
        inputSchema: z.strictObject({ account_id: accountId, message_id: messageId }),
        annotations: READ_ANNOTATIONS,
      },
      (input) =>
        runTool("wa_get_message_details", logger, async () =>
          jsonResult({
            notice: UNTRUSTED_NOTICE,
            details: await manager.port(input.account_id).getMessageDetails(input.message_id),
          }),
        ),
    );

    server.registerTool(
      "wa_get_profile_picture",
      {
        title: "Get a WhatsApp profile picture",
        description:
          "Returns a short-lived address of the profile picture of a contact or a group, or null when there is none or it is private.",
        inputSchema: z.strictObject({
          account_id: accountId,
          id: contactId.describe("ID of a contact or a group"),
        }),
        annotations: READ_ANNOTATIONS,
      },
      (input) =>
        runTool("wa_get_profile_picture", logger, async () =>
          jsonResult({ url: await manager.port(input.account_id).getProfilePictureUrl(input.id) }),
        ),
    );

    server.registerTool(
      "wa_get_pinned_messages",
      {
        title: "Get the pinned messages of a WhatsApp chat",
        description: "Returns the messages that are pinned in a chat.",
        inputSchema: z.strictObject({ account_id: accountId, chat_id: chatId }),
        annotations: READ_ANNOTATIONS,
      },
      (input) =>
        runTool("wa_get_pinned_messages", logger, async () =>
          jsonResult({
            notice: UNTRUSTED_NOTICE,
            messages: [...(await manager.port(input.account_id).getPinnedMessages(input.chat_id))],
          }),
        ),
    );

    server.registerTool(
      "wa_list_status_updates",
      {
        title: "List WhatsApp status updates",
        description:
          "Lists the status updates that the account can see, by contact, with how many are unread. Use wa_get_media for their pictures and videos.",
        inputSchema: z.strictObject({ account_id: accountId }),
        annotations: READ_ANNOTATIONS,
      },
      (input) =>
        runTool("wa_list_status_updates", logger, async () =>
          jsonResult({
            notice: UNTRUSTED_NOTICE,
            updates: [...(await manager.port(input.account_id).listStatusUpdates())],
          }),
        ),
    );

    server.registerTool(
      "wa_list_labels",
      {
        title: "List WhatsApp Business labels",
        description:
          "Lists the labels of a WhatsApp Business account, or the chats that have one label. Other accounts have no labels.",
        inputSchema: z.strictObject({
          account_id: accountId,
          label_id: z
            .string()
            .regex(/^\d{1,20}$/, "Use a label ID as returned by wa_list_labels")
            .optional()
            .describe("Return the chats with this label instead"),
        }),
        annotations: READ_ANNOTATIONS,
      },
      (input) =>
        runTool("wa_list_labels", logger, async () => {
          const port = manager.port(input.account_id);
          return input.label_id === undefined
            ? jsonResult({ labels: [...(await port.listLabels())] })
            : jsonResult({
                notice: UNTRUSTED_NOTICE,
                chats: [...(await port.listChatsWithLabel(input.label_id))],
              });
        }),
    );

    server.registerTool(
      "wa_list_blocked_contacts",
      {
        title: "List blocked WhatsApp contacts",
        description: "Lists the contacts that the account has blocked.",
        inputSchema: z.strictObject({ account_id: accountId }),
        annotations: READ_ANNOTATIONS,
      },
      (input) =>
        runTool("wa_list_blocked_contacts", logger, async () =>
          jsonResult({
            notice: UNTRUSTED_NOTICE,
            contacts: [...(await manager.port(input.account_id).listBlockedContacts())],
          }),
        ),
    );

    server.registerTool(
      "wa_get_common_groups",
      {
        title: "Get the groups shared with a WhatsApp contact",
        description: "Returns the IDs of the groups that the account shares with a contact.",
        inputSchema: z.strictObject({ account_id: accountId, contact_id: contactId }),
        annotations: READ_ANNOTATIONS,
      },
      (input) =>
        runTool("wa_get_common_groups", logger, async () =>
          jsonResult({
            group_ids: [
              ...(await manager.port(input.account_id).getCommonGroups(input.contact_id)),
            ],
          }),
        ),
    );
  };
}
