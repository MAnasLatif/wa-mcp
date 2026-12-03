import type { Readable } from "node:stream";
import whatsapp, { type Contact } from "whatsapp-web.js";
import { AccountError, NotFoundError, UnknownResultError } from "../accounts/errors.js";
import type {
  ChannelAdminAction,
  ChannelReactions,
  ChannelView,
  ChatChanges,
  ChatDetails,
  ChatSummary,
  ContactDetails,
  ContactView,
  EventResponse,
  EventView,
  GroupSettings,
  InviteInfo,
  LabelView,
  MediaFile,
  MemberAction,
  MemberResult,
  MembershipRequest,
  MessageDetails,
  MessageView,
  OutgoingEvent,
  OutgoingFile,
  SendRequest,
  SentMessage,
  StatusUpdate,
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
  /** The raw message of WhatsApp Web, which alone holds the details of an event. */
  readonly _data?: {
    readonly eventName?: string;
    readonly eventDescription?: string | null;
    readonly eventStartTime?: number;
    readonly eventEndTime?: number | null;
    readonly eventLocation?: { readonly name?: string } | null;
    readonly eventJoinLink?: string | null;
    readonly isEventCanceled?: boolean;
  };
  downloadMediaStream?(options: { chunkSize: number }): Promise<WebMediaStream | undefined>;
  react?(reaction: string): Promise<void>;
  getReactions?(): Promise<
    ReadonlyArray<{
      readonly id: string;
      readonly senders: ReadonlyArray<{ readonly senderId: string }>;
    }>
  >;
  getInfo?(): Promise<{
    readonly delivery: ReadonlyArray<{ readonly id: WebId }>;
    readonly read: ReadonlyArray<{ readonly id: WebId }>;
    readonly played: ReadonlyArray<{ readonly id: WebId }>;
  } | null>;
  getPollVotes?(): Promise<
    ReadonlyArray<{
      readonly voter: string;
      readonly selectedOptions: ReadonlyArray<{ readonly name: string }>;
    }>
  >;
  getQuotedMessage?(): Promise<WebMessage | null | undefined>;
  vote?(selectedOptions: string[]): Promise<void>;
  pin?(duration: number): Promise<boolean>;
  unpin?(): Promise<boolean>;
  delete?(everyone?: boolean): Promise<void>;
  edit?(content: string): Promise<unknown>;
  forward?(chatId: string): Promise<void>;
  star?(): Promise<void>;
  unstar?(): Promise<void>;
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
  archive?(): Promise<void>;
  unarchive?(): Promise<void>;
  pin?(): Promise<boolean>;
  unpin?(): Promise<boolean>;
  mute?(): Promise<unknown>;
  unmute?(): Promise<unknown>;
  sendSeen?(): Promise<boolean>;
  markUnread?(): Promise<void>;
  changeLabels?(labelIds: string[]): Promise<void>;
  setSubject?(subject: string): Promise<boolean>;
  setDescription?(description: string): Promise<boolean>;
  setMessagesAdminsOnly?(adminsOnly?: boolean): Promise<boolean>;
  setInfoAdminsOnly?(adminsOnly?: boolean): Promise<boolean>;
  setAddMembersAdminsOnly?(adminsOnly?: boolean): Promise<boolean>;
  setPicture?(media: InstanceType<typeof whatsapp.MessageMedia>): Promise<boolean>;
  deletePicture?(): Promise<boolean>;
  getInviteCode?(): Promise<string>;
  revokeInvite?(): Promise<unknown>;
  addParticipants?(
    ids: string[],
  ): Promise<
    Readonly<Record<string, { readonly code: number; readonly message: string }>> | string
  >;
  removeParticipants?(ids: string[]): Promise<{ readonly status: number }>;
  promoteParticipants?(ids: string[]): Promise<{ readonly status: number }>;
  demoteParticipants?(ids: string[]): Promise<{ readonly status: number }>;
  getGroupMembershipRequests?(): Promise<
    ReadonlyArray<{ readonly id: unknown; readonly t?: number }>
  >;
  approveGroupMembershipRequests?(options: WebRequestOptions): Promise<readonly WebRequestResult[]>;
  rejectGroupMembershipRequests?(options: WebRequestOptions): Promise<readonly WebRequestResult[]>;
  leave?(): Promise<void>;
  delete?(): Promise<boolean>;
  clearMessages?(): Promise<boolean>;
  getCustomerNote?(): Promise<{ readonly content?: string } | null>;
  addOrEditCustomerNote?(note: string): Promise<void>;
  getPinnedMessages?(): Promise<readonly WebMessage[]>;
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
  block?(): Promise<boolean>;
  unblock?(): Promise<boolean>;
}

export interface WebRequestOptions {
  requesterIds: string[];
  sleep: null;
}

export interface WebRequestResult {
  readonly requesterId: string | readonly string[] | null;
  readonly error?: number;
  readonly message: string;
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
  readonly info?: { readonly wid?: WebId } | null | undefined;
  getChats(): Promise<readonly WebChat[]>;
  getChatById(chatId: string): Promise<WebChat>;
  searchMessages(
    query: string,
    options: { chatId?: string; page?: number; limit?: number },
  ): Promise<readonly WebMessage[]>;
  getContactById(contactId: string): Promise<WebContact>;
  getNumberId(phoneNumber: string): Promise<WebId | null>;
  getMessageById(messageId: string): Promise<WebMessage | null | undefined>;
  sendMessage(chatId: string, content: WebContent, options: WebSendOptions): Promise<WebMessage>;
  getProfilePicUrl(id: string): Promise<string | undefined>;
  getBroadcasts(): Promise<
    ReadonlyArray<{
      readonly id: WebId;
      readonly unreadCount?: number;
      readonly msgs?: readonly WebMessage[];
    }>
  >;
  getLabels(): Promise<
    ReadonlyArray<{ readonly id: string; readonly name: string; readonly hexColor: string }>
  >;
  getChatsByLabelId(labelId: string): Promise<readonly WebChat[]>;
  getBlockedContacts(): Promise<readonly WebContact[]>;
  getCommonGroups(contactId: string): Promise<readonly WebId[]>;
  setProfilePicture(media: InstanceType<typeof whatsapp.MessageMedia>): Promise<boolean>;
  deleteProfilePicture(): Promise<boolean>;
  getInviteInfo(code: string): Promise<object>;
  acceptInvite(code: string): Promise<string>;
  createGroup(
    title: string,
    participants: string[],
  ): Promise<
    | {
        readonly gid: WebId;
        readonly participants: Readonly<
          Record<string, { readonly statusCode: number; readonly message: string }>
        >;
      }
    | string
  >;
  setDisplayName(name: string): Promise<boolean>;
  setStatus(status: string): Promise<void>;
  saveOrEditAddressbookContact(
    phoneNumber: string,
    firstName: string,
    lastName: string,
    syncToAddressbook?: boolean,
  ): Promise<void>;
  deleteAddressbookContact(phoneNumber: string): Promise<void>;
  getChannels(): Promise<readonly WebChannel[]>;
  searchChannels(options: { searchText: string; limit: number }): Promise<readonly WebChannel[]>;
  getChannelByInviteCode(code: string): Promise<WebChannel>;
  subscribeToChannel(channelId: string): Promise<boolean>;
  unsubscribeFromChannel(channelId: string): Promise<boolean>;
  createChannel(
    title: string,
    options: { description?: string },
  ): Promise<{ readonly nid: WebId; readonly inviteLink?: string } | string>;
  deleteChannel(channelId: string): Promise<boolean>;
  sendChannelAdminInvite(chatId: string, channelId: string): Promise<boolean>;
  revokeChannelAdminInvite(channelId: string, userId: string): Promise<boolean>;
  demoteChannelAdmin(channelId: string, userId: string): Promise<boolean>;
  acceptChannelAdminInvite(channelId: string): Promise<boolean>;
  transferChannelOwnership(
    channelId: string,
    newOwnerId: string,
    options: { shouldDismissSelfAsAdmin: boolean },
  ): Promise<boolean>;
  revokeStatusMessage(messageId: string): Promise<void>;
  sendResponseToScheduledEvent(response: number, eventMessageId: string): Promise<boolean>;
}

export interface WebChannel {
  readonly id: WebId;
  /** Missing for a channel that WhatsApp Web no longer describes, such as a deleted one. */
  readonly name?: string;
  readonly description?: string;
  readonly isMuted?: boolean;
  setSubject?(subject: string): Promise<boolean>;
  setDescription?(description: string): Promise<boolean>;
  setProfilePicture?(media: InstanceType<typeof whatsapp.MessageMedia>): Promise<boolean>;
  setReactionSetting?(reactionCode: number): Promise<boolean>;
}

/** The codes of whatsapp-web.js for an answer to an event. */
const EVENT_RESPONSE_CODES: Readonly<Record<EventResponse, number>> = {
  none: 0,
  going: 1,
  not_going: 2,
  maybe: 3,
};

/** The codes of whatsapp-web.js for the reactions of a channel. */
const CHANNEL_REACTION_CODES: Readonly<Record<ChannelReactions, number>> = {
  none: 0,
  basic: 1,
  all: 2,
};

const EVENT_TYPE = "event_creation";

/**
 * Builds the library's event. Its call link and its edits use modules that WhatsApp Web no longer
 * has (checked with WhatsApp Web 2.3000.1056643362), so events are sent without a call link.
 * Without "none", the library would ask for one and fail after the hand-over.
 */
function toScheduledEvent(event: OutgoingEvent): InstanceType<typeof whatsapp.ScheduledEvent> {
  return new whatsapp.ScheduledEvent(event.name, event.startTime, {
    messageSecret: undefined,
    callType: "none",
    ...(event.endTime === undefined ? {} : { endTime: event.endTime }),
    ...(event.description === undefined ? {} : { description: event.description }),
    ...(event.location === undefined ? {} : { location: event.location }),
  });
}

/** What whatsapp-web.js sends: a text, a file, a poll, a location or contact cards. */
export type WebContent =
  | string
  | InstanceType<typeof whatsapp.MessageMedia>
  | InstanceType<typeof whatsapp.Poll>
  | InstanceType<typeof whatsapp.ScheduledEvent>
  | InstanceType<typeof whatsapp.Location>
  | Contact[];

export interface WebSendOptions {
  caption?: string;
  quotedMessageId?: string;
  mentions?: string[];
  sendMediaAsDocument?: boolean;
  sendAudioAsVoice?: boolean;
  sendMediaAsSticker?: boolean;
  waitUntilMsgSent?: boolean;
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

  ownId(): string | null {
    return this.#client.info?.wid?._serialized ?? null;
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

  async send(request: SendRequest): Promise<SentMessage> {
    const options: WebSendOptions = {
      // Waits until WhatsApp's server took the message, so that a result means it was sent.
      waitUntilMsgSent: true,
      ...(request.replyTo === undefined ? {} : { quotedMessageId: request.replyTo }),
      // Without this list, WhatsApp shows @<number> as plain text and notifies nobody.
      ...(request.mentions === undefined || request.mentions.length === 0
        ? {}
        : { mentions: [...request.mentions] }),
    };
    let content: WebContent;
    const { file, poll, event, location, contactIds } = request;
    if (event !== undefined) {
      content = toScheduledEvent(event);
    } else if (poll !== undefined) {
      content = new whatsapp.Poll(poll.question, [...poll.options], {
        allowMultipleAnswers: poll.allowMultiple,
        messageSecret: undefined,
      });
    } else if (location !== undefined) {
      content = new whatsapp.Location(location.latitude, location.longitude, {
        ...(location.name === undefined ? {} : { name: location.name }),
        ...(location.address === undefined ? {} : { address: location.address }),
      });
    } else if (contactIds !== undefined) {
      const contacts: Contact[] = [];
      for (const id of contactIds) {
        // getContactById returns the library's own Contact; the port reads it as WebContact.
        contacts.push((await this.#within(this.#client.getContactById(id))) as unknown as Contact);
      }
      content = contacts;
    } else if (file === undefined) {
      content = request.text ?? "";
    } else {
      content = new whatsapp.MessageMedia(
        file.mimeType,
        file.data.toString("base64"),
        file.fileName,
      );
      Object.assign(options, {
        ...(request.text === undefined ? {} : { caption: request.text }),
        ...(file.sendAs === "document" ? { sendMediaAsDocument: true } : {}),
        ...(file.sendAs === "voice_note" ? { sendAudioAsVoice: true } : {}),
        ...(file.sendAs === "sticker" ? { sendMediaAsSticker: true } : {}),
      });
    }
    const sent = await this.#within(
      this.#client.sendMessage(request.chatId, content, options),
      () =>
        new UnknownResultError(
          "WhatsApp did not confirm the message in time, so it may or may not have been sent. Read the chat before deciding to send it again.",
        ),
    );
    return { id: sent.id._serialized, sentAt: isoDate(sent.timestamp) ?? new Date().toISOString() };
  }

  async getMessage(messageId: string): Promise<MessageView> {
    return toMessageView(await this.#message(messageId));
  }

  async deleteMessage(messageId: string, forEveryone: boolean): Promise<void> {
    const message = await this.#message(messageId);
    await this.#within(this.#need(message.delete?.bind(message), "delete")(forEveryone));
  }

  async react(messageId: string, emoji: string): Promise<void> {
    const message = await this.#message(messageId);
    await this.#within(this.#need(message.react?.bind(message), "react to")(emoji));
  }

  async editMessage(messageId: string, text: string): Promise<void> {
    const message = await this.#message(messageId);
    if (!message.fromMe) {
      throw new AccountError("Only the account's own messages can be edited.");
    }
    const edited = await this.#within(this.#need(message.edit?.bind(message), "edit")(text));
    if (edited === null || edited === undefined) {
      throw new AccountError(
        "WhatsApp did not accept the edit. Messages can be edited only for 15 minutes after sending.",
      );
    }
  }

  async forwardMessage(messageId: string, chatId: string): Promise<void> {
    const message = await this.#message(messageId);
    await this.#within(this.#need(message.forward?.bind(message), "forward")(chatId));
  }

  async starMessage(messageId: string, starred: boolean): Promise<void> {
    const message = await this.#message(messageId);
    await this.#within(
      this.#need((starred ? message.star : message.unstar)?.bind(message), "star")(),
    );
  }

  async updateChat(chatId: string, changes: ChatChanges): Promise<ChatDetails> {
    const chat = await this.#chat(chatId);
    const steps: Array<
      [
        boolean | undefined,
        (() => Promise<unknown>) | undefined,
        (() => Promise<unknown>) | undefined,
      ]
    > = [
      [changes.archived, chat.archive?.bind(chat), chat.unarchive?.bind(chat)],
      [changes.pinned, chat.pin?.bind(chat), chat.unpin?.bind(chat)],
      [changes.muted, chat.mute?.bind(chat), chat.unmute?.bind(chat)],
      [changes.read, chat.sendSeen?.bind(chat), chat.markUnread?.bind(chat)],
    ];
    for (const [wanted, turnOn, turnOff] of steps) {
      if (wanted !== undefined) {
        await this.#within(this.#need(wanted ? turnOn : turnOff, "change")());
      }
    }
    return this.getChat(chatId);
  }

  async getMessageDetails(messageId: string): Promise<MessageDetails> {
    const message = await this.#message(messageId);
    // whatsapp-web.js returns nothing instead of an empty list for a message without reactions.
    const reactions = (
      (await this.#within(message.getReactions?.() ?? Promise.resolve([]))) ?? []
    ).map((reaction) => ({
      emoji: reaction.id,
      senders: reaction.senders.map((sender) => sender.senderId),
    }));
    const info = message.fromMe
      ? await this.#within(message.getInfo?.() ?? Promise.resolve(null))
      : null;
    const ids = (entries: ReadonlyArray<{ readonly id: WebId }> | undefined) =>
      (entries ?? []).map((entry) => entry.id._serialized);
    const details: MessageDetails = {
      message: toMessageView(message),
      reactions,
      receipts:
        info === null
          ? null
          : { delivered: ids(info.delivery), read: ids(info.read), played: ids(info.played) },
    };
    const extras: { -readonly [K in "pollVotes" | "quoted"]?: MessageDetails[K] } = {};
    if (message.type === "poll_creation" && message.getPollVotes !== undefined) {
      extras.pollVotes = (await this.#within(message.getPollVotes())).map((vote) => ({
        voter: vote.voter,
        options: vote.selectedOptions.map((option) => option.name),
      }));
    }
    if (message.hasQuotedMsg === true && message.getQuotedMessage !== undefined) {
      const quoted = await this.#within(message.getQuotedMessage());
      if (quoted?.id) {
        extras.quoted = toMessageView(quoted);
      }
    }
    return { ...details, ...extras };
  }

  async getProfilePictureUrl(id: string): Promise<string | null> {
    try {
      return (await this.#within(this.#client.getProfilePicUrl(id))) || null;
    } catch (error) {
      if (error instanceof AccountError) {
        throw error;
      }
      // whatsapp-web.js fails for a picture that is private.
      return null;
    }
  }

  /** Reads the pins through the chat, because the client's own method fails with current WhatsApp Web. */
  async getPinnedMessages(chatId: string): Promise<readonly MessageView[]> {
    const chat = await this.#chat(chatId);
    const pinned = await this.#within(
      this.#need(chat.getPinnedMessages?.bind(chat), "read the pins of")(),
    );
    return pinned.map(toMessageView);
  }

  async listStatusUpdates(): Promise<readonly StatusUpdate[]> {
    return (await this.#within(this.#client.getBroadcasts())).map((broadcast) => ({
      contactId: broadcast.id._serialized,
      unread: broadcast.unreadCount ?? 0,
      messages: (broadcast.msgs ?? []).map(toMessageView),
    }));
  }

  async listLabels(): Promise<readonly LabelView[]> {
    return (await this.#within(this.#client.getLabels())).map((label) => ({
      id: String(label.id),
      name: label.name,
      color: label.hexColor,
    }));
  }

  async listChatsWithLabel(labelId: string): Promise<readonly ChatSummary[]> {
    return (await this.#within(this.#client.getChatsByLabelId(labelId))).map(toChatSummary);
  }

  async setChatLabels(chatId: string, labelIds: readonly string[]): Promise<void> {
    const chat = await this.#chat(chatId);
    await this.#within(this.#need(chat.changeLabels?.bind(chat), "label")([...labelIds]));
  }

  async listBlockedContacts(): Promise<readonly ContactView[]> {
    return (await this.#within(this.#client.getBlockedContacts())).map(toContactView);
  }

  async getCommonGroups(contactId: string): Promise<readonly string[]> {
    return (await this.#within(this.#client.getCommonGroups(contactId))).map(
      (id) => id._serialized,
    );
  }

  async votePoll(messageId: string, options: readonly string[]): Promise<void> {
    const message = await this.#message(messageId);
    if (message.type !== "poll_creation") {
      throw new AccountError("This message is not a poll.");
    }
    await this.#within(this.#need(message.vote?.bind(message), "vote on")([...options]));
  }

  async respondToEvent(messageId: string, response: EventResponse): Promise<void> {
    const message = await this.#message(messageId);
    if (message.type !== EVENT_TYPE) {
      throw new AccountError("This message is not an event.");
    }
    const done = await this.#within(
      this.#client.sendResponseToScheduledEvent(EVENT_RESPONSE_CODES[response], messageId),
    );
    if (!done) {
      throw new AccountError(
        "WhatsApp Web could not answer this event. Read the chat and try again.",
      );
    }
  }

  async pinMessage(messageId: string, durationSeconds: number | null): Promise<void> {
    const message = await this.#message(messageId);
    let done: boolean;
    try {
      done = await this.#within(
        durationSeconds === null
          ? this.#need(message.unpin?.bind(message), "unpin")()
          : this.#need(message.pin?.bind(message), "pin")(durationSeconds),
      );
    } catch (error) {
      if (error instanceof AccountError) {
        throw error;
      }
      // whatsapp-web.js 1.34.8 fails inside WhatsApp Web here, for example in the own chat.
      done = false;
    }
    if (!done) {
      throw new AccountError(
        "WhatsApp Web did not pin or unpin this message. In a group, only admins can pin when the group allows it, and the library cannot pin in the account's own chat.",
      );
    }
  }

  async updateGroup(chatId: string, settings: GroupSettings): Promise<ChatDetails> {
    const group = await this.#group(chatId);
    const steps: Array<[unknown, ((value: never) => Promise<boolean>) | undefined, string]> = [
      [settings.subject, group.setSubject?.bind(group), "the subject"],
      [settings.description, group.setDescription?.bind(group), "the description"],
      [settings.messagesAdminsOnly, group.setMessagesAdminsOnly?.bind(group), "who may send"],
      [settings.infoAdminsOnly, group.setInfoAdminsOnly?.bind(group), "who may edit the info"],
      [
        settings.addMembersAdminsOnly,
        group.setAddMembersAdminsOnly?.bind(group),
        "who may add members",
      ],
    ];
    for (const [value, change, what] of steps) {
      if (value !== undefined) {
        const accepted = await this.#within(this.#need(change, "change")(value as never));
        if (!accepted) {
          throw new AccountError(
            `WhatsApp did not accept changing ${what}. Only group admins can change it when the group allows only them.`,
          );
        }
      }
    }
    return this.getChat(chatId);
  }

  async setPicture(chatId: string | null, file: OutgoingFile | null): Promise<void> {
    const media =
      file === null
        ? null
        : new whatsapp.MessageMedia(file.mimeType, file.data.toString("base64"), file.fileName);
    let accepted: boolean;
    if (chatId === null) {
      accepted = await this.#within(
        media === null
          ? this.#client.deleteProfilePicture()
          : this.#client.setProfilePicture(media),
      );
    } else {
      const group = await this.#group(chatId);
      accepted = await this.#within(
        media === null
          ? this.#need(group.deletePicture?.bind(group), "remove the picture of")()
          : this.#need(group.setPicture?.bind(group), "set the picture of")(media),
      );
    }
    if (!accepted) {
      throw new AccountError(
        "WhatsApp did not accept the picture. Use a JPEG or PNG image; in a group, admins may be the only ones allowed.",
      );
    }
  }

  async getGroupInvite(chatId: string): Promise<string> {
    const group = await this.#group(chatId);
    try {
      return await this.#within(this.#need(group.getInviteCode?.bind(group), "invite to")());
    } catch (error) {
      if (error instanceof AccountError) {
        throw error;
      }
      throw new AccountError("Only group admins can see the invite link.");
    }
  }

  async revokeGroupInvite(chatId: string): Promise<string> {
    const group = await this.#group(chatId);
    await this.#within(this.#need(group.revokeInvite?.bind(group), "revoke the invite of")());
    return this.getGroupInvite(chatId);
  }

  async getInviteInfo(code: string): Promise<InviteInfo> {
    let info: Record<string, unknown>;
    try {
      info = (await this.#within(this.#client.getInviteInfo(code))) as Record<string, unknown>;
    } catch (error) {
      if (error instanceof AccountError) {
        throw error;
      }
      throw new NotFoundError("This invite code is not valid, or it was revoked.");
    }
    const groupId = (info["id"] as WebId | undefined)?._serialized ?? null;
    return {
      groupId,
      subject: typeof info["subject"] === "string" ? info["subject"] : null,
      size: typeof info["size"] === "number" ? info["size"] : null,
    };
  }

  async joinGroup(code: string): Promise<string> {
    try {
      return await this.#within(this.#client.acceptInvite(code));
    } catch (error) {
      if (error instanceof AccountError) {
        throw error;
      }
      throw new AccountError("WhatsApp did not accept this invite. It may be revoked or full.");
    }
  }

  async changeGroupMembers(
    chatId: string,
    action: MemberAction,
    memberIds: readonly string[],
  ): Promise<readonly MemberResult[]> {
    const group = await this.#group(chatId);
    const ids = [...memberIds];
    if (action === "add") {
      const result = await this.#within(
        this.#need(group.addParticipants?.bind(group), "add to")(ids),
      );
      if (typeof result === "string") {
        throw new AccountError(`WhatsApp did not add the members: ${result}`);
      }
      return ids.map((id) => {
        const entry = result[id];
        return {
          id,
          ok: entry?.code === 200,
          message: entry?.message ?? "No answer for this member.",
        };
      });
    }
    if (action === "approve" || action === "reject") {
      const decide =
        action === "approve"
          ? group.approveGroupMembershipRequests?.bind(group)
          : group.rejectGroupMembershipRequests?.bind(group);
      const results = await this.#within(
        this.#need(decide, "answer requests of")({ requesterIds: ids, sleep: null }),
      );
      return ids.map((id) => {
        const entry = results.find((candidate) =>
          Array.isArray(candidate.requesterId)
            ? candidate.requesterId.includes(id)
            : candidate.requesterId === id,
        );
        return {
          id,
          ok: entry !== undefined && entry.error === undefined,
          message: entry?.message ?? "No answer for this request.",
        };
      });
    }
    const change = {
      remove: group.removeParticipants?.bind(group),
      promote: group.promoteParticipants?.bind(group),
      demote: group.demoteParticipants?.bind(group),
    }[action];
    const { status } = await this.#within(this.#need(change, `${action} members of`)(ids));
    const ok = status === 200;
    return ids.map((id) => ({
      id,
      ok,
      message: ok ? "Done." : `WhatsApp answered with status ${status}. Only admins can do this.`,
    }));
  }

  async listMembershipRequests(chatId: string): Promise<readonly MembershipRequest[]> {
    const group = await this.#group(chatId);
    const requests = await this.#within(
      this.#need(group.getGroupMembershipRequests?.bind(group), "read the requests of")(),
    );
    return requests.map((request) => ({
      id: (request.id as WebId | undefined)?._serialized ?? String(request.id),
      requestedAt: isoDate(request.t),
    }));
  }

  async leaveGroup(chatId: string): Promise<void> {
    const group = await this.#group(chatId);
    await this.#within(this.#need(group.leave?.bind(group), "leave")());
  }

  async createGroup(
    name: string,
    memberIds: readonly string[],
  ): Promise<{ readonly chatId: string; readonly members: readonly MemberResult[] }> {
    const result = await this.#within(this.#client.createGroup(name, [...memberIds]));
    if (typeof result === "string") {
      throw new AccountError(`WhatsApp did not create the group: ${result}`);
    }
    return {
      chatId: result.gid._serialized,
      members: memberIds.map((id) => {
        const entry = result.participants[id];
        return {
          id,
          ok: entry?.statusCode === 200,
          message: entry?.message ?? "No answer for this member.",
        };
      }),
    };
  }

  async setBlocked(contactId: string, blocked: boolean): Promise<void> {
    let contact: WebContact;
    try {
      contact = await this.#within(this.#client.getContactById(contactId));
    } catch (error) {
      if (error instanceof AccountError) {
        throw error;
      }
      throw new NotFoundError("WhatsApp has no contact with this ID.");
    }
    const change = blocked ? contact.block?.bind(contact) : contact.unblock?.bind(contact);
    await this.#within(this.#need(change, blocked ? "block" : "unblock")());
  }

  async updateMyProfile(changes: {
    readonly name?: string;
    readonly about?: string;
  }): Promise<void> {
    if (changes.name !== undefined) {
      const accepted = await this.#within(this.#client.setDisplayName(changes.name));
      if (!accepted) {
        throw new AccountError("WhatsApp did not accept the name.");
      }
    }
    if (changes.about !== undefined) {
      await this.#within(this.#client.setStatus(changes.about));
    }
  }

  async saveContact(phoneNumber: string, firstName: string, lastName: string): Promise<void> {
    await this.#within(
      this.#client.saveOrEditAddressbookContact(phoneNumber, firstName, lastName, true),
    );
  }

  async deleteSavedContact(phoneNumber: string): Promise<void> {
    await this.#within(this.#client.deleteAddressbookContact(phoneNumber));
  }

  async listChannels(query?: string): Promise<readonly ChannelView[]> {
    const channels = await this.#within(
      query === undefined
        ? this.#client.getChannels()
        : this.#client.searchChannels({ searchText: query, limit: 50 }),
    );
    return channels.map(toChannelView);
  }

  async getChannelByInvite(code: string): Promise<ChannelView> {
    try {
      return toChannelView(await this.#within(this.#client.getChannelByInviteCode(code)));
    } catch (error) {
      if (error instanceof AccountError) {
        throw error;
      }
      throw new NotFoundError("This channel invite is not valid.");
    }
  }

  async followChannel(channelId: string, follow: boolean): Promise<void> {
    const done = await this.#within(
      follow
        ? this.#client.subscribeToChannel(channelId)
        : this.#client.unsubscribeFromChannel(channelId),
    );
    if (!done) {
      throw new AccountError("WhatsApp did not accept this. Check the channel ID.");
    }
  }

  async createChannel(
    name: string,
    description: string | undefined,
  ): Promise<{ readonly channelId: string; readonly inviteLink: string | null }> {
    const result = await this.#within(
      this.#client.createChannel(name, description === undefined ? {} : { description }),
    );
    if (typeof result === "string") {
      throw new AccountError(`WhatsApp did not create the channel: ${result}`);
    }
    return { channelId: result.nid._serialized, inviteLink: result.inviteLink ?? null };
  }

  async updateChannel(
    channelId: string,
    changes: {
      readonly name?: string;
      readonly description?: string;
      readonly picture?: OutgoingFile;
      readonly reactions?: ChannelReactions;
    },
  ): Promise<void> {
    const channel = (await this.#chat(channelId)) as unknown as WebChannel;
    const { name, description, picture, reactions } = changes;
    const steps: Array<() => Promise<boolean>> = [];
    if (name !== undefined) {
      steps.push(() => this.#need(channel.setSubject?.bind(channel), "change")(name));
    }
    if (description !== undefined) {
      steps.push(() => this.#need(channel.setDescription?.bind(channel), "change")(description));
    }
    if (picture !== undefined) {
      const media = new whatsapp.MessageMedia(
        picture.mimeType,
        picture.data.toString("base64"),
        picture.fileName,
      );
      steps.push(() => this.#need(channel.setProfilePicture?.bind(channel), "change")(media));
    }
    if (reactions !== undefined) {
      const code = CHANNEL_REACTION_CODES[reactions];
      steps.push(() => this.#need(channel.setReactionSetting?.bind(channel), "change")(code));
    }
    for (const step of steps) {
      if (!(await this.#within(step()))) {
        throw new AccountError(
          "WhatsApp did not accept the change. Only channel admins can make it.",
        );
      }
    }
  }

  async manageChannelAdmin(
    channelId: string,
    action: ChannelAdminAction,
    contactId: string | null,
  ): Promise<void> {
    if (action !== "accept" && contactId === null) {
      throw new AccountError("Name the contact for this action.");
    }
    const user = contactId ?? "";
    const calls: Readonly<Record<ChannelAdminAction, () => Promise<boolean>>> = {
      invite: () => this.#client.sendChannelAdminInvite(user, channelId),
      revoke_invite: () => this.#client.revokeChannelAdminInvite(channelId, user),
      demote: () => this.#client.demoteChannelAdmin(channelId, user),
      accept: () => this.#client.acceptChannelAdminInvite(channelId),
      transfer: () =>
        this.#client.transferChannelOwnership(channelId, user, { shouldDismissSelfAsAdmin: false }),
    };
    if (!(await this.#within(calls[action]()))) {
      throw new AccountError(
        "WhatsApp did not accept this. Only the channel's owner or admins can do it.",
      );
    }
  }

  async deleteChannel(channelId: string): Promise<void> {
    if (!(await this.#within(this.#client.deleteChannel(channelId)))) {
      throw new AccountError("WhatsApp did not delete the channel. Only its owner can.");
    }
  }

  async deleteStatus(messageId: string): Promise<void> {
    await this.#within(this.#client.revokeStatusMessage(messageId));
  }

  async deleteChat(chatId: string, clearOnly: boolean): Promise<void> {
    const chat = await this.#chat(chatId);
    const change = clearOnly ? chat.clearMessages?.bind(chat) : chat.delete?.bind(chat);
    if (!(await this.#within(this.#need(change, clearOnly ? "clear" : "delete")()))) {
      throw new AccountError("WhatsApp did not accept this.");
    }
  }

  async getCustomerNote(chatId: string): Promise<string | null> {
    const chat = await this.#chat(chatId);
    const note = await this.#notes(
      this.#need(chat.getCustomerNote?.bind(chat), "read the note of")(),
    );
    return note?.content ?? null;
  }

  async setCustomerNote(chatId: string, note: string): Promise<void> {
    const chat = await this.#chat(chatId);
    await this.#notes(this.#need(chat.addOrEditCustomerNote?.bind(chat), "write a note on")(note));
  }

  /** whatsapp-web.js 1.34.8 looks for a notes setting that current WhatsApp Web no longer has. */
  async #notes<T>(work: Promise<T>): Promise<T> {
    try {
      return await this.#within(work);
    } catch (error) {
      if (error instanceof AccountError) {
        throw error;
      }
      throw new AccountError(
        "WhatsApp Web did not allow customer notes. They need WhatsApp Business, and whatsapp-web.js 1.34.8 cannot use them with the current WhatsApp Web.",
      );
    }
  }

  async #group(chatId: string): Promise<WebChat> {
    const chat = await this.#chat(chatId);
    if (!chat.isGroup) {
      throw new AccountError("This chat is not a group.");
    }
    return chat;
  }

  /** Throws a clear error when whatsapp-web.js lacks a method that WhatsApp Web needs. */
  #need<F extends (...args: never[]) => unknown>(method: F | undefined, action: string): F {
    if (method === undefined) {
      throw new AccountError(`WhatsApp Web cannot ${action} this item.`);
    }
    return method;
  }

  async #message(messageId: string): Promise<WebMessage & object> {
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
    return message;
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
  #within<T>(
    work: Promise<T>,
    timedOut: () => AccountError = () =>
      new AccountError(
        "WhatsApp Web did not answer in time. Try again. If it keeps happening, disconnect and connect the account.",
      ),
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(timedOut()), this.#timeoutMs);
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
  const event = toEventView(message);
  if (event !== undefined) {
    return { ...view, event };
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

function toEventView(message: WebMessage): EventView | undefined {
  const data = message._data;
  const startTime = isoDate(data?.eventStartTime);
  if (message.type !== EVENT_TYPE || data === undefined || startTime === null) {
    return undefined;
  }
  return {
    name: data.eventName ?? message.body,
    description: data.eventDescription || null,
    startTime,
    endTime: isoDate(data.eventEndTime ?? undefined),
    location: data.eventLocation?.name || null,
    callLink: data.eventJoinLink || null,
    isCanceled: data.isEventCanceled === true,
  };
}

function toChannelView(channel: WebChannel): ChannelView {
  return {
    id: channel.id._serialized,
    name: channel.name ?? "",
    description: channel.description ?? "",
    muted: channel.isMuted === true,
  };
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
