import { z } from "zod";

export const accountId = z
  .string()
  .max(64)
  .describe("ID of the account, as returned by wa_list_accounts");

/** A WhatsApp ID, such as 923001234567@c.us for a person or 1203630@g.us for a group. */
const whatsAppId = z
  .string()
  .regex(
    /^[\w.+-]{1,64}@(c\.us|g\.us|lid|newsletter|broadcast)$/,
    "Use an ID as returned by WhatsApp, such as 923001234567@c.us",
  );

export const chatId = whatsAppId.describe("ID of the chat, as returned by wa_list_chats");

export const contactId = whatsAppId.describe(
  "ID of the contact, as returned by wa_list_contacts or wa_find_number",
);
