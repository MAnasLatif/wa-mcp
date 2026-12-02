import { z } from "zod";
import type { AccountManager } from "../accounts/account-manager.js";
import { AccountError } from "../accounts/errors.js";
import type { OutgoingEvent, SendRequest } from "../accounts/whatsapp-port.js";
import type { Logger } from "../logging/logger.js";
import type { ApprovedContacts } from "../sending/approved-contacts.js";
import { type SendJournal, sendKey } from "../sending/send-journal.js";
import { existingChat, sendOnce } from "../sending/send-rules.js";
import type { ToolRegistration } from "../server/mcp-server.js";
import { accountId, chatId, contactId, messageId } from "./schemas.js";
import { jsonResult, runTool } from "./tool-result.js";

const SENDS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

const CHANGES = { ...SENDS, idempotentHint: true } as const;

const allowRepeat = z
  .boolean()
  .default(false)
  .describe("Send again even though the same went to the same chat in the last 10 minutes");

const eventTime = z.iso
  .datetime({ offset: true })
  .describe("Date and time with its offset, such as 2026-12-24T18:30:00+05:00");

/** Checks the order of the times, because WhatsApp shows an event that ends before it starts. */
function eventDetails(details: {
  name: string;
  start_time: string;
  end_time?: string | undefined;
  description?: string | undefined;
  location?: string | undefined;
}): OutgoingEvent {
  const startTime = new Date(details.start_time);
  const endTime = details.end_time === undefined ? undefined : new Date(details.end_time);
  if (endTime !== undefined && endTime <= startTime) {
    throw new AccountError("The end_time must be after the start_time.");
  }
  return {
    name: details.name,
    startTime,
    ...(endTime === undefined ? {} : { endTime }),
    ...(details.description === undefined ? {} : { description: details.description }),
    ...(details.location === undefined ? {} : { location: details.location }),
  };
}

/** WhatsApp pins for one day, one week or one month. */
const PIN_SECONDS = { "1": 86_400, "7": 604_800, "30": 2_592_000 } as const;

/** Sends polls, events, locations and contact cards, and votes, answers, pins and labels. */
export function registerComposeTools(
  manager: AccountManager,
  journal: SendJournal,
  contacts: ApprovedContacts,
  logger: Logger,
): ToolRegistration {
  /** Sends to an existing chat once, the same way as text messages. */
  const send = async (
    tool: string,
    input: { account_id: string; chat_id: string; allow_repeat: boolean },
    request: SendRequest,
  ) => {
    const port = manager.port(input.account_id);
    const chatName = await existingChat(
      port,
      input.chat_id,
      contacts.labelOf(input.account_id, input.chat_id),
    );
    const key = sendKey([input.account_id, input.chat_id, tool, JSON.stringify(request)]);
    const sent = await sendOnce(port, journal, key, input.allow_repeat, request);
    return jsonResult({
      status: "sent",
      message_id: sent.id,
      sent_at: sent.sentAt,
      chat: { id: input.chat_id, name: chatName },
    });
  };

  return (server) => {
    server.registerTool(
      "wa_send_poll",
      {
        title: "Send a WhatsApp poll",
        description:
          "Sends a poll to a chat that the account already has. Show the owner the question and the options first.",
        inputSchema: z.strictObject({
          account_id: accountId,
          chat_id: chatId,
          question: z.string().min(1).max(255),
          options: z
            .array(z.string().min(1).max(100))
            .min(2)
            .max(12)
            .refine((items) => new Set(items).size === items.length, "Give each option once"),
          allow_multiple: z.boolean().default(false).describe("Let people choose several options"),
          allow_repeat: allowRepeat,
        }),
        annotations: SENDS,
      },
      (input) =>
        runTool("wa_send_poll", logger, () =>
          send("wa_send_poll", input, {
            chatId: input.chat_id,
            poll: {
              question: input.question,
              options: input.options,
              allowMultiple: input.allow_multiple,
            },
          }),
        ),
    );

    server.registerTool(
      "wa_send_location",
      {
        title: "Send a WhatsApp location",
        description:
          "Sends a location to a chat that the account already has. Show the owner the place first.",
        inputSchema: z.strictObject({
          account_id: accountId,
          chat_id: chatId,
          latitude: z.number().min(-90).max(90),
          longitude: z.number().min(-180).max(180),
          name: z.string().min(1).max(200).optional(),
          address: z.string().min(1).max(300).optional(),
          allow_repeat: allowRepeat,
        }),
        annotations: SENDS,
      },
      (input) =>
        runTool("wa_send_location", logger, () =>
          send("wa_send_location", input, {
            chatId: input.chat_id,
            location: {
              latitude: input.latitude,
              longitude: input.longitude,
              ...(input.name === undefined ? {} : { name: input.name }),
              ...(input.address === undefined ? {} : { address: input.address }),
            },
          }),
        ),
    );

    server.registerTool(
      "wa_send_contact_card",
      {
        title: "Send WhatsApp contact cards",
        description:
          "Sends one to five contacts as cards to a chat that the account already has. Show the owner which contacts first.",
        inputSchema: z.strictObject({
          account_id: accountId,
          chat_id: chatId,
          contact_ids: z.array(contactId).min(1).max(5),
          allow_repeat: allowRepeat,
        }),
        annotations: SENDS,
      },
      (input) =>
        runTool("wa_send_contact_card", logger, () =>
          send("wa_send_contact_card", input, {
            chatId: input.chat_id,
            contactIds: input.contact_ids,
          }),
        ),
    );

    server.registerTool(
      "wa_vote_poll",
      {
        title: "Vote in a WhatsApp poll",
        description:
          "Votes in a poll with one or more of its options, or removes the vote with no options.",
        inputSchema: z.strictObject({
          account_id: accountId,
          message_id: messageId,
          options: z.array(z.string().min(1).max(100)).max(12).describe("Names of the options"),
        }),
        annotations: CHANGES,
      },
      (input) =>
        runTool("wa_vote_poll", logger, async () => {
          await manager.port(input.account_id).votePoll(input.message_id, input.options);
          return jsonResult({ status: input.options.length === 0 ? "vote_removed" : "voted" });
        }),
    );

    server.registerTool(
      "wa_send_event",
      {
        title: "Send a WhatsApp event",
        description:
          "Sends an event invitation to a chat that the account already has. Members can answer whether they go. Show the owner the name, the times and the place first.",
        inputSchema: z.strictObject({
          account_id: accountId,
          chat_id: chatId,
          name: z.string().trim().min(1).max(100),
          start_time: eventTime,
          end_time: eventTime.optional(),
          description: z.string().max(2048).optional(),
          location: z.string().min(1).max(200).optional().describe("The place, as text"),
          allow_repeat: allowRepeat,
        }),
        annotations: SENDS,
      },
      (input) =>
        runTool("wa_send_event", logger, () =>
          send("wa_send_event", input, {
            chatId: input.chat_id,
            event: eventDetails(input),
          }),
        ),
    );

    server.registerTool(
      "wa_respond_to_event",
      {
        title: "Answer a WhatsApp event",
        description:
          "Answers an event invitation: going, not going or maybe, or takes an earlier answer back with none.",
        inputSchema: z.strictObject({
          account_id: accountId,
          message_id: messageId,
          response: z.enum(["going", "not_going", "maybe", "none"]),
        }),
        annotations: CHANGES,
      },
      (input) =>
        runTool("wa_respond_to_event", logger, async () => {
          await manager.port(input.account_id).respondToEvent(input.message_id, input.response);
          return jsonResult({
            status: input.response === "none" ? "response_removed" : "answered",
          });
        }),
    );

    server.registerTool(
      "wa_pin_message",
      {
        title: "Pin a WhatsApp message",
        description: "Pins a message in its chat for everyone, for 1, 7 or 30 days, or unpins it.",
        inputSchema: z.strictObject({
          account_id: accountId,
          message_id: messageId,
          pinned: z.boolean(),
          days: z.enum(["1", "7", "30"]).default("7").describe("How long the pin lasts"),
        }),
        annotations: CHANGES,
      },
      (input) =>
        runTool("wa_pin_message", logger, async () => {
          await manager
            .port(input.account_id)
            .pinMessage(input.message_id, input.pinned ? PIN_SECONDS[input.days] : null);
          return jsonResult({ status: input.pinned ? "pinned" : "unpinned" });
        }),
    );

    server.registerTool(
      "wa_set_chat_labels",
      {
        title: "Set the labels of a WhatsApp chat",
        description:
          "Replaces the labels of a chat in a WhatsApp Business account. An empty list removes them all.",
        inputSchema: z.strictObject({
          account_id: accountId,
          chat_id: chatId,
          label_ids: z
            .array(z.string().regex(/^\d{1,20}$/, "Use label IDs as returned by wa_list_labels"))
            .max(20),
        }),
        annotations: CHANGES,
      },
      (input) =>
        runTool("wa_set_chat_labels", logger, async () => {
          await manager.port(input.account_id).setChatLabels(input.chat_id, input.label_ids);
          return jsonResult({ status: "labels_set" });
        }),
    );
  };
}
