import { AccountError, NotFoundError } from "./errors.js";
import { SECURITY_PREFIX, type SecurityMessages } from "./security-messages.js";
import type { MessageDetails, MessageView, SendRequest, WhatsAppPort } from "./whatsapp-port.js";

const NOT_FOUND = "WhatsApp has no message with this ID for this account.";

/** Methods that act on one message by its ID, as their first argument. */
const BY_MESSAGE_ID = [
  "openMedia",
  "deleteMessage",
  "react",
  "editMessage",
  "forwardMessage",
  "starMessage",
  "votePoll",
  "respondToEvent",
  "pinMessage",
  "deleteStatus",
] as const;

function refuseReserved(text: string | undefined): void {
  if (text?.trimStart().startsWith(SECURITY_PREFIX)) {
    throw new AccountError(
      `Texts that start with "${SECURITY_PREFIX}" are reserved for the server's security messages.`,
    );
  }
}

/**
 * The port as every client sees it: the server's security messages in the owner's own chat,
 * such as a PIN, do not exist. A client could otherwise read a PIN and confirm an owner page
 * itself. This is the one place that hides them, so that no tool can forget to.
 */
export function shieldPort(
  inner: WhatsAppPort,
  accountId: string,
  security: SecurityMessages,
): WhatsAppPort {
  const isHidden = (message: MessageView) => security.isHidden(accountId, message);
  const visible = (messages: readonly MessageView[]) =>
    messages.filter((message) => !isHidden(message));
  const known = (messageId: string) => {
    if (security.isHiddenId(accountId, messageId)) {
      throw new NotFoundError(NOT_FOUND);
    }
  };
  const shown = (message: MessageView) => {
    if (isHidden(message)) {
      throw new NotFoundError(NOT_FOUND);
    }
    return message;
  };

  const overrides: Partial<WhatsAppPort> = {
    readMessages: async (chatId, count) => visible(await inner.readMessages(chatId, count)),
    searchMessages: async (query, options) => visible(await inner.searchMessages(query, options)),
    getPinnedMessages: async (chatId) => visible(await inner.getPinnedMessages(chatId)),
    getMessage: async (messageId) => {
      known(messageId);
      return shown(await inner.getMessage(messageId));
    },
    getMessageDetails: async (messageId): Promise<MessageDetails> => {
      known(messageId);
      const details = await inner.getMessageDetails(messageId);
      shown(details.message);
      if (details.quoted !== undefined && isHidden(details.quoted)) {
        const { quoted: _hidden, ...rest } = details;
        return rest;
      }
      return details;
    },
    send: async (request: SendRequest) => {
      refuseReserved(request.text);
      if (request.replyTo !== undefined) {
        // A reply quotes the message, and would carry it to the chat.
        known(request.replyTo);
      }
      return inner.send(request);
    },
    editMessage: async (messageId, text) => {
      known(messageId);
      refuseReserved(text);
      return inner.editMessage(messageId, text);
    },
  };
  for (const name of BY_MESSAGE_ID) {
    if (overrides[name] === undefined) {
      const method = inner[name] as (messageId: string, ...rest: never[]) => Promise<unknown>;
      Object.assign(overrides, {
        [name]: async (messageId: string, ...rest: never[]) => {
          known(messageId);
          return method.call(inner, messageId, ...rest);
        },
      });
    }
  }

  return new Proxy(inner, {
    get(target, property, receiver) {
      if (typeof property === "string" && Object.hasOwn(overrides, property)) {
        return overrides[property as keyof WhatsAppPort];
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
