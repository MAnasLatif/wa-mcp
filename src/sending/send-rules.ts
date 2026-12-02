import { AccountError, UnknownResultError } from "../accounts/errors.js";
import type { SendRequest, SentMessage, WhatsAppPort } from "../accounts/whatsapp-port.js";
import type { SendJournal } from "./send-journal.js";

const NEW_RECIPIENT_HELP =
  "This chat is not in the account's chat list, so it would be a new recipient. Sending to a new recipient needs the owner's approval outside the conversation: with wa_send_to_new_chat for one message, or with wa_approve_contacts to approve the contact for later messages too.";

/**
 * Sending is allowed only to chats that the account already has, to contacts that the owner
 * approved for it (D42), and to the account itself, because its own chat reaches nobody else.
 *
 * @param approvedLabel how the owner approved this contact, or undefined if never
 */
export async function existingChat(
  port: WhatsAppPort,
  id: string,
  approvedLabel?: string,
): Promise<string> {
  if (id === port.ownId()) {
    return "You";
  }
  const chat = (await port.listChats()).find((candidate) => candidate.id === id);
  if (chat !== undefined) {
    return chat.name;
  }
  if (approvedLabel !== undefined) {
    return approvedLabel;
  }
  throw new AccountError(NEW_RECIPIENT_HELP);
}

/**
 * Records the send before WhatsApp gets it, and reports any failure after that as an unknown
 * result, because the message may have left anyway and must not be sent twice.
 */
export async function sendOnce(
  port: WhatsAppPort,
  journal: SendJournal,
  key: string,
  repeat: boolean,
  request: SendRequest,
): Promise<SentMessage> {
  journal.begin(key, repeat);
  try {
    const sent = await port.send(request);
    journal.finish(key, "sent");
    return sent;
  } catch (error) {
    journal.finish(key, "unknown");
    if (error instanceof UnknownResultError) {
      throw error;
    }
    throw new UnknownResultError(
      "WhatsApp reported a problem while sending, so the message may or may not have been sent. Read the chat before deciding to send it again.",
    );
  }
}
