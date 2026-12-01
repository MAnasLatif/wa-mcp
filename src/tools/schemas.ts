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

/** A phone number as people write it, turned into digits with the country code. */
export const phoneNumber = z
  .string()
  .regex(/^\+?[0-9][0-9 ()-]{5,23}$/, "Use digits, with the country code")
  .transform((value) => value.replace(/\D/g, ""))
  .describe("Phone number with country code, for example +92 300 1234567");

/** A WhatsApp message ID, such as false_923001234567@c.us_3EB0C0A1B2C3D4E5F6. */
export const messageId = z
  .string()
  .regex(
    /^(true|false)_[\w.+-]{1,64}@(c\.us|g\.us|lid|newsletter|broadcast)_[\w.@+-]{1,160}$/,
    "Use a message ID as returned by wa_read_messages",
  )
  .describe("ID of the message, as returned by wa_read_messages or wa_search_messages");
