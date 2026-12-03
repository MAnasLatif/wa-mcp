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
  readonly event?: EventView;
}

/** A WhatsApp event invitation, as it appears in a chat. */
export interface EventView {
  readonly name: string;
  readonly description: string | null;
  readonly startTime: string;
  readonly endTime: string | null;
  readonly location: string | null;
  /** The WhatsApp call link of the event, if it has one. */
  readonly callLink: string | null;
  readonly isCanceled: boolean;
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

/** A file that a client sends. */
export interface OutgoingFile {
  readonly data: Buffer;
  readonly mimeType: string;
  readonly fileName: string | null;
  /** How WhatsApp shows it: as chosen by its type, as a document, a voice note or a sticker. */
  readonly sendAs: "auto" | "document" | "voice_note" | "sticker";
}

export interface OutgoingPoll {
  readonly question: string;
  readonly options: readonly string[];
  readonly allowMultiple: boolean;
}

export interface OutgoingLocation {
  readonly latitude: number;
  readonly longitude: number;
  readonly name?: string;
  readonly address?: string;
}

/** An event invitation to send. */
export interface OutgoingEvent {
  readonly name: string;
  readonly startTime: Date;
  readonly endTime?: Date;
  readonly description?: string;
  readonly location?: string;
}

/** Whether the account goes to an event; none takes an earlier answer back. */
export type EventResponse = "going" | "not_going" | "maybe" | "none";

/** Which reactions the followers of a channel may use. */
export type ChannelReactions = "none" | "basic" | "all";

/** What to send: a text, a file with an optional caption, a poll, an event, a location or contact cards. */
export interface SendRequest {
  readonly chatId: string;
  /** The text, or the caption of a file. */
  readonly text?: string;
  readonly file?: OutgoingFile;
  readonly poll?: OutgoingPoll;
  readonly event?: OutgoingEvent;
  readonly location?: OutgoingLocation;
  /** Contacts to send as cards. */
  readonly contactIds?: readonly string[];
  /** The ID of the message that this one replies to. */
  readonly replyTo?: string;
  /** Contacts tagged in the text; the text holds @<number> for each. */
  readonly mentions?: readonly string[];
}

export interface SentMessage {
  readonly id: string;
  readonly sentAt: string;
}

export interface MessageDetails {
  readonly message: MessageView;
  readonly reactions: ReadonlyArray<{
    readonly emoji: string;
    readonly senders: readonly string[];
  }>;
  /** Who received, read or played the message. Only for the account's own messages. */
  readonly receipts: {
    readonly delivered: readonly string[];
    readonly read: readonly string[];
    readonly played: readonly string[];
  } | null;
  /** Only for polls. */
  readonly pollVotes?: ReadonlyArray<{
    readonly voter: string;
    readonly options: readonly string[];
  }>;
  /** The message that this one replies to. */
  readonly quoted?: MessageView;
}

export interface StatusUpdate {
  readonly contactId: string;
  readonly unread: number;
  readonly messages: readonly MessageView[];
}

export interface LabelView {
  readonly id: string;
  readonly name: string;
  readonly color: string;
}

/** Changes to a group. A missing field stays as it is. */
export interface GroupSettings {
  readonly subject?: string;
  readonly description?: string;
  readonly messagesAdminsOnly?: boolean;
  readonly infoAdminsOnly?: boolean;
  readonly addMembersAdminsOnly?: boolean;
}

export type MemberAction = "add" | "remove" | "promote" | "demote" | "approve" | "reject";

export interface MemberResult {
  readonly id: string;
  readonly ok: boolean;
  /** What WhatsApp answered for this member. */
  readonly message: string;
}

export interface MembershipRequest {
  readonly id: string;
  readonly requestedAt: string | null;
}

export interface InviteInfo {
  readonly groupId: string | null;
  readonly subject: string | null;
  readonly size: number | null;
}

export interface ChannelView {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly muted: boolean;
}

export type ChannelAdminAction = "invite" | "revoke_invite" | "demote" | "accept" | "transfer";

/** Changes to the state of a chat. A missing field stays as it is. */
export interface ChatChanges {
  readonly archived?: boolean;
  readonly pinned?: boolean;
  readonly muted?: boolean;
  readonly read?: boolean;
}

export interface WhatsAppPort {
  /** The account's own WhatsApp ID, whose chat is the "Message yourself" chat. */
  ownId(): string | null;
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
  /**
   * Sends a message or a file.
   *
   * @throws {UnknownResultError} when WhatsApp did not confirm in time
   */
  send(request: SendRequest): Promise<SentMessage>;
  /** @throws {NotFoundError} when the message does not exist */
  getMessage(messageId: string): Promise<MessageView>;
  /** Deletes a message for everyone, or only on the account's devices. */
  deleteMessage(messageId: string, forEveryone: boolean): Promise<void>;
  /** Reacts with an emoji, or removes the reaction with an empty string. */
  react(messageId: string, emoji: string): Promise<void>;
  /** Changes the text of one of the account's own messages. */
  editMessage(messageId: string, text: string): Promise<void>;
  forwardMessage(messageId: string, chatId: string): Promise<void>;
  starMessage(messageId: string, starred: boolean): Promise<void>;
  updateChat(chatId: string, changes: ChatChanges): Promise<ChatDetails>;
  getMessageDetails(messageId: string): Promise<MessageDetails>;
  /** A short-lived address of the picture, or null when there is none or it is private. */
  getProfilePictureUrl(id: string): Promise<string | null>;
  getPinnedMessages(chatId: string): Promise<readonly MessageView[]>;
  listStatusUpdates(): Promise<readonly StatusUpdate[]>;
  /** Labels exist only in WhatsApp Business. */
  listLabels(): Promise<readonly LabelView[]>;
  listChatsWithLabel(labelId: string): Promise<readonly ChatSummary[]>;
  /** Replaces the labels of a chat. */
  setChatLabels(chatId: string, labelIds: readonly string[]): Promise<void>;
  listBlockedContacts(): Promise<readonly ContactView[]>;
  /** IDs of the groups that the account shares with a contact. */
  getCommonGroups(contactId: string): Promise<readonly string[]>;
  votePoll(messageId: string, options: readonly string[]): Promise<void>;
  respondToEvent(messageId: string, response: EventResponse): Promise<void>;
  /** Pins a message for the given time, or unpins it with null. */
  pinMessage(messageId: string, durationSeconds: number | null): Promise<void>;
  /** @throws {AccountError} when the chat is not a group or the account is not allowed */
  updateGroup(chatId: string, settings: GroupSettings): Promise<ChatDetails>;
  /** Sets or removes the picture of a group, or of the account itself with a null chat. */
  setPicture(chatId: string | null, file: OutgoingFile | null): Promise<void>;
  /** The invite code of a group, for https://chat.whatsapp.com/<code>. */
  getGroupInvite(chatId: string): Promise<string>;
  /** Makes the old invite code useless and returns a new one. */
  revokeGroupInvite(chatId: string): Promise<string>;
  getInviteInfo(code: string): Promise<InviteInfo>;
  /** Joins a group by its invite code and returns its chat ID. */
  joinGroup(code: string): Promise<string>;
  changeGroupMembers(
    chatId: string,
    action: MemberAction,
    memberIds: readonly string[],
  ): Promise<readonly MemberResult[]>;
  listMembershipRequests(chatId: string): Promise<readonly MembershipRequest[]>;
  leaveGroup(chatId: string): Promise<void>;
  createGroup(
    name: string,
    memberIds: readonly string[],
  ): Promise<{ readonly chatId: string; readonly members: readonly MemberResult[] }>;
  setBlocked(contactId: string, blocked: boolean): Promise<void>;
  updateMyProfile(changes: { readonly name?: string; readonly about?: string }): Promise<void>;
  /** Saves a phone number in the phone's address book, or changes its name. */
  saveContact(phoneNumber: string, firstName: string, lastName: string): Promise<void>;
  deleteSavedContact(phoneNumber: string): Promise<void>;
  /** The channels that the account follows, or found by a search. */
  listChannels(query?: string): Promise<readonly ChannelView[]>;
  /** @throws {NotFoundError} when the code leads to no channel */
  getChannelByInvite(code: string): Promise<ChannelView>;
  followChannel(channelId: string, follow: boolean): Promise<void>;
  /** Creates a channel and returns its ID and invite link. */
  createChannel(
    name: string,
    description: string | undefined,
  ): Promise<{ readonly channelId: string; readonly inviteLink: string | null }>;
  updateChannel(
    channelId: string,
    changes: {
      readonly name?: string;
      readonly description?: string;
      readonly picture?: OutgoingFile;
      readonly reactions?: ChannelReactions;
    },
  ): Promise<void>;
  /** Invites, revokes, demotes or hands over an admin, or accepts an invitation. */
  manageChannelAdmin(
    channelId: string,
    action: ChannelAdminAction,
    contactId: string | null,
  ): Promise<void>;
  deleteChannel(channelId: string): Promise<void>;
  /** Deletes one of the account's own status updates. */
  deleteStatus(messageId: string): Promise<void>;
  /** Deletes a chat, or only clears its messages. */
  deleteChat(chatId: string, clearOnly: boolean): Promise<void>;
  /** The note of a WhatsApp Business account about a customer, or null. */
  getCustomerNote(chatId: string): Promise<string | null>;
  setCustomerNote(chatId: string, note: string): Promise<void>;
}
