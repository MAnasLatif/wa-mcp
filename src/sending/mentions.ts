import type { WhatsAppPort } from "../accounts/whatsapp-port.js";
import type { Logger } from "../logging/logger.js";

/** @<number> at the start of the text or after a non-word character, so e-mail addresses stay out. */
const TAGGED_NUMBER = /(?<!\w)@(\d{5,20})(?!\w)/g;

/**
 * The contacts to tag in a message. Mentions that the caller gives are used as they are.
 * Otherwise, in a group, every @<number> in the text that belongs to a member is tagged, so
 * that a tag written in the text alone still reaches the person. Numbers of people outside the
 * group stay plain text.
 */
export async function mentionsFor(
  port: WhatsAppPort,
  logger: Logger,
  chatId: string,
  text: string,
  given: readonly string[] | undefined,
): Promise<readonly string[] | undefined> {
  if (given !== undefined) {
    return given.length === 0 ? undefined : [...new Set(given)];
  }
  if (!chatId.endsWith("@g.us")) {
    return undefined;
  }
  const tagged = new Set(Array.from(text.matchAll(TAGGED_NUMBER), (match) => `${match[1]}@c.us`));
  if (tagged.size === 0) {
    return undefined;
  }
  let members: readonly { readonly id: string }[];
  try {
    members = (await port.getChat(chatId)).group?.members ?? [];
  } catch (error) {
    // The tags are a convenience: the message still goes out, with the numbers as plain text.
    logger.warn("send.mentions_unknown", {
      reason: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
  const found = members.map((member) => member.id).filter((id) => tagged.has(id));
  return found.length === 0 ? undefined : found;
}
