import type { Readable } from "node:stream";

/**
 * What the tools can do with one connected account, in plain data. Only `src/whatsapp`
 * implements it, so no tool depends on whatsapp-web.js.
 */

export interface ChatSummary {
  readonly id: string;
  readonly name: string;
  readonly isGroup: boolean;
  readonly unreadCount: number;
  /** Time of the last activity, as an ISO date, or null when WhatsApp has none. */
  readonly lastActivity: string | null;
  readonly archived: boolean;
  readonly pinned: boolean;
  readonly muted: boolean;
}

export interface GroupMember {
  readonly id: string;
  readonly isAdmin: boolean;
  readonly isOwner: boolean;
}

export interface ChatDetails extends ChatSummary {
  readonly isReadOnly: boolean;
  /** Only for groups. */
  readonly group?: {
    readonly description: string;
    readonly createdAt: string | null;
    readonly members: readonly GroupMember[];
  };
}

export interface MessageView {
  readonly id: string;
  readonly chatId: string;
  /** The sender. In a group, the member who wrote the message. */
  readonly from: string;
  readonly fromMe: boolean;
  readonly sentAt: string;
  /** The WhatsApp message type, such as chat, image, ptt, document or location. */
  readonly type: string;
  /** The text or caption exactly as received. */
  readonly body: string;
  readonly hasMedia: boolean;
  readonly isForwarded: boolean;
  /** Whether the message replies to another message. */
  readonly isReply: boolean;
  readonly location?: {
    readonly latitude: number;
    readonly longitude: number;
    readonly name?: string;
  };
  readonly poll?: { readonly question: string; readonly options: readonly string[] };
}

export interface ContactView {
  readonly id: string;
  readonly number: string;
  /** The name saved on the owner's phone. */
  readonly name?: string;
  /** The name that the contact chose. */
  readonly pushName?: string;
  readonly isMyContact: boolean;
  readonly isBusiness: boolean;
  readonly isGroup: boolean;
  readonly isBlocked: boolean;
}

export interface ContactDetails extends ContactView {
  readonly about: string | null;
}

/** A file of a message, read in chunks so that a large file never fills the memory. */
export interface MediaFile {
  /** The type that the sender's app declared. */
  readonly mimeType: string;
  /** The name that the sender gave, if any. Untrusted. */
  readonly fileName: string | null;
  /** The size in bytes, if WhatsApp knows it. */
  readonly size: number | null;
  /** The bytes exactly as WhatsApp delivered them. */
  readonly stream: Readable;
}

export interface WhatsAppPort {
  listChats(): Promise<readonly ChatSummary[]>;
  /** @throws {NotFoundError} when the chat does not exist */
  getChat(chatId: string): Promise<ChatDetails>;
  /** Returns up to `count` of the latest messages, oldest first. */
  readMessages(chatId: string, count: number): Promise<readonly MessageView[]>;
  searchMessages(
    query: string,
    options: { readonly chatId?: string; readonly page: number; readonly limit: number },
  ): Promise<readonly MessageView[]>;
  listContacts(): Promise<readonly ContactView[]>;
  /** @throws {NotFoundError} when the contact does not exist */
  getContact(contactId: string): Promise<ContactDetails>;
  /** Returns the WhatsApp ID of a phone number, or null when it has no WhatsApp. */
  findNumber(phoneNumber: string): Promise<string | null>;
  /**
   * Opens the file of a message.
   *
   * @throws {NotFoundError} when the message does not exist
   * @throws {AccountError} when the message has no file, or WhatsApp no longer has it
   */
  openMedia(messageId: string): Promise<MediaFile>;
}
