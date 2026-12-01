import type { Readable } from "node:stream";
import { AccountError, NotFoundError } from "../accounts/errors.js";
import type {
  ChatDetails,
  ChatSummary,
  ContactDetails,
  ContactView,
  MediaFile,
  MessageView,
  WhatsAppPort,
} from "../accounts/whatsapp-port.js";

/**
 * The parts of whatsapp-web.js objects that the port reads. They are written out, because the
 * library's own types are wider than what it delivers, and so that tests can use plain objects.
 */
interface WebId {
  readonly _serialized: string;
}

export interface WebMessage {
  readonly id: WebId;
  readonly from: string;
  readonly to: string;
  readonly author?: string | undefined;
  readonly fromMe: boolean;
  readonly timestamp: number;
  readonly type: string;
  readonly body: string;
  readonly hasMedia: boolean;
  readonly isForwarded?: boolean;
  readonly hasQuotedMsg?: boolean;
  readonly location?: {
    readonly latitude: number | string;
    readonly longitude: number | string;
    readonly description?: string;
    readonly name?: string;
  };
  readonly pollName?: string;
  readonly pollOptions?: ReadonlyArray<string | { readonly name: string }>;
  downloadMediaStream?(options: { chunkSize: number }): Promise<WebMediaStream | undefined>;
}

export interface WebMediaStream {
  readonly stream: Readable;
  readonly mimetype?: string | undefined;
  readonly filename?: string | null | undefined;
  readonly filesize?: number | null | undefined;
}

export interface WebChat {
  readonly id: WebId;
  readonly name: string;
  readonly isGroup: boolean;
  readonly isReadOnly?: boolean;
  readonly unreadCount: number;
  readonly timestamp?: number;
  readonly archived?: boolean;
  readonly pinned?: boolean;
  readonly isMuted?: boolean;
  readonly description?: string;
  readonly createdAt?: Date;
  readonly participants?: ReadonlyArray<{
    readonly id: WebId;
    readonly isAdmin: boolean;
    readonly isSuperAdmin: boolean;
  }>;
  fetchMessages(options: { limit: number }): Promise<readonly WebMessage[]>;
  /** Asks the phone to send older messages of this chat. */
  syncHistory?(): Promise<boolean>;
}

export interface WebContact {
  readonly id: WebId;
  readonly number: string;
  readonly name?: string | undefined;
  readonly pushname?: string | undefined;
  readonly isMyContact: boolean;
  readonly isBusiness: boolean;
  readonly isGroup: boolean;
  readonly isBlocked: boolean;
  getAbout(): Promise<string | null>;
}

/** A contact as `pageContacts` returns it from inside WhatsApp Web. */
export interface PageContact {
  readonly id: string;
  readonly number: string;
  readonly name: string | null;
  readonly pushname: string | null;
  readonly isMyContact: boolean;
  readonly isBusiness: boolean;
  readonly isGroup: boolean;
  readonly isBlocked: boolean;
}

/** The browser tab of WhatsApp Web. */
export interface WebPage {
  evaluate<Result>(pageFunction: () => Result): Promise<Awaited<Result>>;
}

/** The methods of the whatsapp-web.js client that the port uses. */
export interface WebReader {
  readonly pupPage?: WebPage | null | undefined;
  getChats(): Promise<readonly WebChat[]>;
  getChatById(chatId: string): Promise<WebChat>;
  searchMessages(
    query: string,
    options: { chatId?: string; page?: number; limit?: number },
  ): Promise<readonly WebMessage[]>;
  getContactById(contactId: string): Promise<WebContact>;
  getNumberId(phoneNumber: string): Promise<WebId | null>;
  getMessageById(messageId: string): Promise<WebMessage | null | undefined>;
}

/**
 * Each chunk crosses from the browser as base64 in one message. Large messages crashed the tab
 * of WhatsApp Web before, so the chunks stay small.
 */
const MEDIA_CHUNK_BYTES = 1024 * 1024;

/** A call that takes longer is reported, so that a tool never waits forever. */
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Translates whatsapp-web.js objects into the plain data of the port, and nothing more. Every
 * call has a time limit, because a call into WhatsApp Web can hang, for example after its tab
 * crashed.
 */
export class WebPort implements WhatsAppPort {
  readonly #client: WebReader;
  readonly #timeoutMs: number;

  constructor(client: WebReader, timeoutMs = DEFAULT_TIMEOUT_MS) {
    this.#client = client;
    this.#timeoutMs = timeoutMs;
  }

  async listChats(): Promise<readonly ChatSummary[]> {
    return (await this.#within(this.#client.getChats())).map(toChatSummary);
  }

  async getChat(chatId: string): Promise<ChatDetails> {
    return toChatDetails(await this.#chat(chatId));
  }

  async readMessages(chatId: string, count: number): Promise<readonly MessageView[]> {
    const chat = await this.#chat(chatId);
    const messages = await this.#within(chat.fetchMessages({ limit: count }));
    if (messages.length < count) {
      // A newly linked device has only recent messages. The phone sends older ones over time.
      chat.syncHistory?.().catch(() => undefined);
    }
    return messages.map(toMessageView);
  }

  async searchMessages(
    query: string,
    options: { readonly chatId?: string; readonly page: number; readonly limit: number },
  ): Promise<readonly MessageView[]> {
    const found = await this.#within(
      this.#client.searchMessages(query, {
        ...(options.chatId === undefined ? {} : { chatId: options.chatId }),
        page: options.page,
        limit: options.limit,
      }),
    );
    return found.map(toMessageView);
  }

  /**
   * Reads the contacts inside WhatsApp Web and returns only the fields that the port needs.
   * whatsapp-web.js returns whole contact objects instead, and with about a thousand contacts
   * that crashed the tab of WhatsApp Web.
   */
  async listContacts(): Promise<readonly ContactView[]> {
    const page = this.#client.pupPage;
    if (!page) {
      throw new AccountError("WhatsApp Web is not open. Connect the account again.");
    }
    return (await this.#within(page.evaluate(pageContacts))).map(fromPageContact);
  }

  async getContact(contactId: string): Promise<ContactDetails> {
    let contact: WebContact;
    try {
      contact = await this.#within(this.#client.getContactById(contactId));
    } catch (error) {
      if (error instanceof AccountError) {
        throw error;
      }
      throw new NotFoundError(
        "WhatsApp has no contact with this ID. List the contacts, or look the number up first.",
      );
    }
    let about: string | null = null;
    try {
      about = await this.#within(contact.getAbout());
    } catch {
      // The about text is private for many contacts, and whatsapp-web.js 1.34.8 fails to read
      // it with current WhatsApp Web. The rest is still useful.
    }
    return { ...toContactView(contact), about };
  }

  async findNumber(phoneNumber: string): Promise<string | null> {
    try {
      return (await this.#within(this.#client.getNumberId(phoneNumber)))?._serialized ?? null;
    } catch (error) {
      // whatsapp-web.js fails for a number that cannot exist, such as one without a country.
      if (error instanceof AccountError) {
        throw error;
      }
      return null;
    }
  }

  async openMedia(messageId: string): Promise<MediaFile> {
    let message: WebMessage | null | undefined;
    try {
      message = await this.#within(this.#client.getMessageById(messageId));
    } catch (error) {
      if (error instanceof AccountError) {
        throw error;
      }
    }
    if (!message?.id) {
      throw new NotFoundError(
        "WhatsApp Web has no message with this ID for this account. Read the chat to see the IDs.",
      );
    }
    if (!message.hasMedia || message.downloadMediaStream === undefined) {
      throw new AccountError("This message has no file.");
    }
    const media = await this.#within(message.downloadMediaStream({ chunkSize: MEDIA_CHUNK_BYTES }));
    if (media === undefined) {
      throw new AccountError("WhatsApp no longer has this file. Ask the sender to send it again.");
    }
    return {
      mimeType: media.mimetype || "application/octet-stream",
      fileName: media.filename || null,
      size: typeof media.filesize === "number" ? media.filesize : null,
      stream: media.stream,
    };
  }

  /** whatsapp-web.js fails in different ways for an unknown chat, so every failure is reported alike. */
  async #chat(chatId: string): Promise<WebChat> {
    try {
      const chat = await this.#within(this.#client.getChatById(chatId));
      if (chat?.id !== undefined) {
        return chat;
      }
    } catch (error) {
      if (error instanceof AccountError) {
        throw error;
      }
    }
    throw new NotFoundError(
      "WhatsApp has no chat with this ID for this account. List the chats to see the IDs.",
    );
  }

  /** Rejects when the work takes longer than the time limit. */
  #within<T>(work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new AccountError(
              "WhatsApp Web did not answer in time. Try again. If it keeps happening, disconnect and connect the account.",
            ),
          ),
        this.#timeoutMs,
      );
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
  }
}

/**
 * Runs inside WhatsApp Web, so it may use nothing from outside its own body. It reads the
 * same modules that whatsapp-web.js 1.34.8 reads for its contacts.
 */
export function pageContacts(): PageContact[] {
  interface Wid {
    readonly _serialized: string;
    readonly user: string;
    isLid?(): boolean;
  }
  interface Model {
    readonly id: Wid;
    readonly phoneNumber?: Wid;
    readonly isBusiness?: boolean;
    readonly isContactBlocked?: boolean;
  }
  const page = globalThis as unknown as { require(name: string): unknown };
  const collections = page.require("WAWebCollections") as {
    Contact: { getModelsArray(): Model[] };
  };
  const getters = page.require("WAWebContactGetters") as {
    getName(model: Model): string | undefined;
    getPushname(model: Model): string | undefined;
    getIsGroup(model: Model): boolean;
  };
  const frontend = page.require("WAWebFrontendContactGetters") as {
    getIsMyContact(model: Model): boolean;
  };
  return collections.Contact.getModelsArray().map((model) => {
    // A contact known only by its private ID is shown with its phone number, as the library does.
    const wid = model.id.isLid?.() && model.phoneNumber ? model.phoneNumber : model.id;
    return {
      id: wid._serialized,
      number: wid.user,
      name: getters.getName(model) ?? null,
      pushname: getters.getPushname(model) ?? null,
      isMyContact: frontend.getIsMyContact(model),
      isBusiness: model.isBusiness === true,
      isGroup: getters.getIsGroup(model),
      isBlocked: model.isContactBlocked === true,
    };
  });
}

function fromPageContact(contact: PageContact): ContactView {
  return {
    id: contact.id,
    number: contact.number,
    ...(contact.name ? { name: contact.name } : {}),
    ...(contact.pushname ? { pushName: contact.pushname } : {}),
    isMyContact: contact.isMyContact,
    isBusiness: contact.isBusiness,
    isGroup: contact.isGroup,
    isBlocked: contact.isBlocked,
  };
}

function isoDate(seconds: number | undefined): string | null {
  return seconds === undefined || seconds <= 0 ? null : new Date(seconds * 1000).toISOString();
}

export function toChatSummary(chat: WebChat): ChatSummary {
  return {
    id: chat.id._serialized,
    name: chat.name,
    isGroup: chat.isGroup,
    unreadCount: chat.unreadCount,
    lastActivity: isoDate(chat.timestamp),
    archived: chat.archived === true,
    pinned: chat.pinned === true,
    muted: chat.isMuted === true,
  };
}

function toChatDetails(chat: WebChat): ChatDetails {
  const summary = toChatSummary(chat);
  if (!chat.isGroup) {
    return { ...summary, isReadOnly: chat.isReadOnly === true };
  }
  return {
    ...summary,
    isReadOnly: chat.isReadOnly === true,
    group: {
      description: chat.description ?? "",
      createdAt: chat.createdAt instanceof Date ? chat.createdAt.toISOString() : null,
      members: (chat.participants ?? []).map((member) => ({
        id: member.id._serialized,
        isAdmin: member.isAdmin || member.isSuperAdmin,
        isOwner: member.isSuperAdmin,
      })),
    },
  };
}

export function toMessageView(message: WebMessage): MessageView {
  const view: MessageView = {
    id: message.id._serialized,
    chatId: message.fromMe ? message.to : message.from,
    from: message.author ?? message.from,
    fromMe: message.fromMe,
    sentAt: isoDate(message.timestamp) ?? new Date(0).toISOString(),
    type: message.type,
    body: message.body,
    hasMedia: message.hasMedia,
    isForwarded: message.isForwarded === true,
    isReply: message.hasQuotedMsg === true,
  };
  const { location } = message;
  if (message.type === "location" && location !== undefined) {
    const name = location.name ?? location.description;
    return {
      ...view,
      location: {
        latitude: Number(location.latitude),
        longitude: Number(location.longitude),
        ...(name === undefined ? {} : { name }),
      },
    };
  }
  if (message.type === "poll_creation" && message.pollName !== undefined) {
    return {
      ...view,
      poll: {
        question: message.pollName,
        options: (message.pollOptions ?? []).map((option) =>
          typeof option === "string" ? option : option.name,
        ),
      },
    };
  }
  return view;
}

function toContactView(contact: WebContact): ContactView {
  return {
    id: contact.id._serialized,
    number: contact.number,
    ...(contact.name ? { name: contact.name } : {}),
    ...(contact.pushname ? { pushName: contact.pushname } : {}),
    isMyContact: contact.isMyContact,
    isBusiness: contact.isBusiness,
    isGroup: contact.isGroup,
    isBlocked: contact.isBlocked,
  };
}
