import { Readable } from "node:stream";
import { AccountError, NotFoundError } from "../accounts/errors.js";
import type { SessionEvents, WhatsAppSession } from "../accounts/session.js";
import type {
  ChatDetails,
  ChatSummary,
  ContactDetails,
  ContactView,
  MediaFile,
  MessageView,
  WhatsAppPort,
} from "../accounts/whatsapp-port.js";

/** A WhatsApp account in memory, for tests that need no browser. */
export class FakePort implements WhatsAppPort {
  chats: ChatDetails[] = [];
  /** Messages of each chat, oldest first. */
  messages = new Map<string, MessageView[]>();
  contacts: ContactDetails[] = [];
  numbers = new Map<string, string>();
  /** Files by message ID. */
  files = new Map<string, { mimeType: string; fileName: string | null; bytes: Buffer }>();
  /** How many files were opened. */
  opened = 0;
  /** The last options that searchMessages received. */
  lastSearch: { query: string; chatId?: string; page: number; limit: number } | undefined;

  async listChats(): Promise<readonly ChatSummary[]> {
    return this.chats;
  }

  async getChat(chatId: string): Promise<ChatDetails> {
    const chat = this.chats.find((candidate) => candidate.id === chatId);
    if (chat === undefined) {
      throw new NotFoundError("WhatsApp has no chat with this ID for this account.");
    }
    return chat;
  }

  async readMessages(chatId: string, count: number): Promise<readonly MessageView[]> {
    await this.getChat(chatId);
    return (this.messages.get(chatId) ?? []).slice(-count);
  }

  async searchMessages(
    query: string,
    options: { readonly chatId?: string; readonly page: number; readonly limit: number },
  ): Promise<readonly MessageView[]> {
    this.lastSearch = { query, ...options };
    const all = [...this.messages.values()]
      .flat()
      .filter((message) => options.chatId === undefined || message.chatId === options.chatId)
      .filter((message) => message.body.includes(query));
    return all.slice((options.page - 1) * options.limit, options.page * options.limit);
  }

  async listContacts(): Promise<readonly ContactView[]> {
    return this.contacts;
  }

  async getContact(contactId: string): Promise<ContactDetails> {
    const contact = this.contacts.find((candidate) => candidate.id === contactId);
    if (contact === undefined) {
      throw new NotFoundError("WhatsApp has no contact with this ID.");
    }
    return contact;
  }

  async findNumber(phoneNumber: string): Promise<string | null> {
    return this.numbers.get(phoneNumber) ?? null;
  }

  async openMedia(messageId: string): Promise<MediaFile> {
    const file = this.files.get(messageId);
    if (file === undefined) {
      if (messageId.includes("nofile")) {
        throw new AccountError("This message has no file.");
      }
      throw new NotFoundError("WhatsApp Web has no message with this ID for this account.");
    }
    this.opened += 1;
    // Several chunks, as whatsapp-web.js delivers them.
    const chunks = [];
    for (let start = 0; start < file.bytes.length; start += 1000) {
      chunks.push(file.bytes.subarray(start, start + 1000));
    }
    return {
      mimeType: file.mimeType,
      fileName: file.fileName,
      size: file.bytes.length,
      stream: Readable.from(chunks),
    };
  }
}

/** A session that starts at once and uses the given port. */
export function fakeSession(port: WhatsAppPort = new FakePort()): WhatsAppSession {
  return { start: async () => undefined, stop: async () => undefined, port };
}

export function chat(id: string, overrides: Partial<ChatDetails> = {}): ChatDetails {
  return {
    id,
    name: id.split("@")[0] ?? id,
    isGroup: id.endsWith("@g.us"),
    unreadCount: 0,
    lastActivity: "2026-12-01T10:00:00.000Z",
    archived: false,
    pinned: false,
    muted: false,
    isReadOnly: false,
    ...overrides,
  };
}

export function message(chatId: string, number: number, body = `message ${number}`): MessageView {
  return {
    id: `false_${chatId}_${number}`,
    chatId,
    from: chatId,
    fromMe: false,
    sentAt: new Date(Date.UTC(2026, 11, 1, 10, 0, number)).toISOString(),
    type: "chat",
    body,
    hasMedia: false,
    isForwarded: false,
    isReply: false,
  };
}

export function contact(id: string, overrides: Partial<ContactDetails> = {}): ContactDetails {
  return {
    id,
    number: id.split("@")[0] ?? id,
    isMyContact: true,
    isBusiness: false,
    isGroup: false,
    isBlocked: false,
    about: null,
    ...overrides,
  };
}

/** Builds a session factory whose sessions report events and use the ports given per account. */
export function fakeSessionFactory(
  ports: Map<string, WhatsAppPort>,
  events: SessionEvents[] = [],
): (accountId: string, sessionEvents: SessionEvents) => WhatsAppSession {
  return (accountId, sessionEvents) => {
    events.push(sessionEvents);
    let port = ports.get(accountId);
    if (port === undefined) {
      port = new FakePort();
      ports.set(accountId, port);
    }
    return fakeSession(port);
  };
}
