import { Readable } from "node:stream";
import { AccountError, NotFoundError, UnknownResultError } from "../accounts/errors.js";
import type { SessionEvents, WhatsAppSession } from "../accounts/session.js";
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
  GroupSettings,
  InviteInfo,
  LabelView,
  MediaFile,
  MemberAction,
  MemberResult,
  MembershipRequest,
  MessageDetails,
  MessageView,
  OutgoingFile,
  SendRequest,
  SentMessage,
  StatusUpdate,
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
  /** Every send that reached this fake WhatsApp. */
  sent: SendRequest[] = [];
  /** Every change to a message, as "action:messageId:value". */
  changes: string[] = [];
  pictures = new Map<string, string>();
  pinned = new Map<string, MessageView[]>();
  statuses: StatusUpdate[] = [];
  labels: LabelView[] = [];
  labelChats = new Map<string, ChatSummary[]>();
  blocked: ContactView[] = [];
  commonGroups = new Map<string, string[]>();
  /** How the next send ends: normally, unconfirmed, or with an error. */
  nextSend: "ok" | "unknown" | "error" = "ok";
  /** The last options that searchMessages received. */
  lastSearch: { query: string; chatId?: string; page: number; limit: number } | undefined;

  /** The account's own ID. */
  self: string | null = "999@c.us";

  ownId(): string | null {
    return this.self;
  }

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

  async send(request: SendRequest): Promise<SentMessage> {
    this.sent.push(request);
    const outcome = this.nextSend;
    this.nextSend = "ok";
    if (outcome === "unknown") {
      throw new UnknownResultError(
        "WhatsApp did not confirm the message in time, so it may or may not have been sent.",
      );
    }
    if (outcome === "error") {
      throw new Error("Evaluation failed");
    }
    return {
      id: `true_${request.chatId}_SENT${this.sent.length}`,
      sentAt: "2026-12-01T10:00:00.000Z",
    };
  }

  async getMessage(messageId: string): Promise<MessageView> {
    this.#known(messageId);
    const found = [...this.messages.values()].flat().find((item) => item.id === messageId);
    return found ?? message("1@c.us", 0, "A message");
  }

  async deleteMessage(messageId: string, forEveryone: boolean): Promise<void> {
    this.#known(messageId);
    this.changes.push(`delete:${messageId}:${forEveryone}`);
  }

  async react(messageId: string, emoji: string): Promise<void> {
    this.#known(messageId);
    this.changes.push(`react:${messageId}:${emoji}`);
  }

  async editMessage(messageId: string, text: string): Promise<void> {
    this.#known(messageId);
    this.changes.push(`edit:${messageId}:${text}`);
  }

  async forwardMessage(messageId: string, chatId: string): Promise<void> {
    this.#known(messageId);
    this.changes.push(`forward:${messageId}:${chatId}`);
  }

  async starMessage(messageId: string, starred: boolean): Promise<void> {
    this.#known(messageId);
    this.changes.push(`star:${messageId}:${starred}`);
  }

  async updateChat(chatId: string, changes: ChatChanges): Promise<ChatDetails> {
    const chat = await this.getChat(chatId);
    const updated: ChatDetails = {
      ...chat,
      ...(changes.archived === undefined ? {} : { archived: changes.archived }),
      ...(changes.pinned === undefined ? {} : { pinned: changes.pinned }),
      ...(changes.muted === undefined ? {} : { muted: changes.muted }),
      ...(changes.read === undefined ? {} : { unreadCount: changes.read ? 0 : 1 }),
    };
    this.chats = this.chats.map((candidate) => (candidate.id === chatId ? updated : candidate));
    return updated;
  }

  async getMessageDetails(messageId: string): Promise<MessageDetails> {
    const message = await this.getMessage(messageId);
    return {
      message,
      reactions: [{ emoji: "👍", senders: ["1@c.us"] }],
      receipts: message.fromMe ? { delivered: ["1@c.us"], read: [], played: [] } : null,
    };
  }

  async getProfilePictureUrl(id: string): Promise<string | null> {
    return this.pictures.get(id) ?? null;
  }

  async getPinnedMessages(chatId: string): Promise<readonly MessageView[]> {
    await this.getChat(chatId);
    return this.pinned.get(chatId) ?? [];
  }

  async listStatusUpdates(): Promise<readonly StatusUpdate[]> {
    return this.statuses;
  }

  async listLabels(): Promise<readonly LabelView[]> {
    return this.labels;
  }

  async listChatsWithLabel(labelId: string): Promise<readonly ChatSummary[]> {
    return this.labelChats.get(labelId) ?? [];
  }

  async setChatLabels(chatId: string, labelIds: readonly string[]): Promise<void> {
    await this.getChat(chatId);
    this.changes.push(`labels:${chatId}:${labelIds.join(",")}`);
  }

  async listBlockedContacts(): Promise<readonly ContactView[]> {
    return this.blocked;
  }

  async getCommonGroups(contactId: string): Promise<readonly string[]> {
    return this.commonGroups.get(contactId) ?? [];
  }

  async votePoll(messageId: string, options: readonly string[]): Promise<void> {
    this.#known(messageId);
    this.changes.push(`vote:${messageId}:${options.join(",")}`);
  }

  async respondToEvent(messageId: string, response: EventResponse): Promise<void> {
    this.#known(messageId);
    this.changes.push(`event-response:${messageId}:${response}`);
  }

  async pinMessage(messageId: string, durationSeconds: number | null): Promise<void> {
    this.#known(messageId);
    this.changes.push(`pin:${messageId}:${durationSeconds}`);
  }

  async updateGroup(chatId: string, settings: GroupSettings): Promise<ChatDetails> {
    await this.#groupOf(chatId);
    this.changes.push(`group:${chatId}:${JSON.stringify(settings)}`);
    return this.getChat(chatId);
  }

  async setPicture(chatId: string | null, file: OutgoingFile | null): Promise<void> {
    this.changes.push(`picture:${chatId}:${file === null ? "none" : file.data.length}`);
  }

  async getGroupInvite(chatId: string): Promise<string> {
    await this.#groupOf(chatId);
    return "AbCdEfGhIjKlMnOp";
  }

  async revokeGroupInvite(chatId: string): Promise<string> {
    await this.#groupOf(chatId);
    this.changes.push(`revoke:${chatId}`);
    return "NewCodeNewCode12";
  }

  async getInviteInfo(code: string): Promise<InviteInfo> {
    if (code !== "AbCdEfGhIjKlMnOp") {
      throw new NotFoundError("This invite code is not valid, or it was revoked.");
    }
    return { groupId: "120@g.us", subject: "Family", size: 5 };
  }

  async joinGroup(code: string): Promise<string> {
    this.changes.push(`join:${code}`);
    return "120@g.us";
  }

  async changeGroupMembers(
    chatId: string,
    action: MemberAction,
    memberIds: readonly string[],
  ): Promise<readonly MemberResult[]> {
    await this.#groupOf(chatId);
    this.changes.push(`members:${chatId}:${action}:${memberIds.join(",")}`);
    return memberIds.map((id) => ({ id, ok: true, message: "Done." }));
  }

  async listMembershipRequests(chatId: string): Promise<readonly MembershipRequest[]> {
    await this.#groupOf(chatId);
    return [{ id: "5@c.us", requestedAt: "2026-12-01T10:00:00.000Z" }];
  }

  async leaveGroup(chatId: string): Promise<void> {
    await this.#groupOf(chatId);
    this.changes.push(`leave:${chatId}`);
  }

  async createGroup(
    name: string,
    memberIds: readonly string[],
  ): Promise<{ readonly chatId: string; readonly members: readonly MemberResult[] }> {
    this.changes.push(`create:${name}:${memberIds.join(",")}`);
    return {
      chatId: "777@g.us",
      members: memberIds.map((id) => ({ id, ok: true, message: "Done." })),
    };
  }

  async setBlocked(contactId: string, blocked: boolean): Promise<void> {
    this.changes.push(`blocked:${contactId}:${blocked}`);
  }

  async updateMyProfile(changes: {
    readonly name?: string;
    readonly about?: string;
  }): Promise<void> {
    this.changes.push(`profile:${JSON.stringify(changes)}`);
  }

  async saveContact(phoneNumber: string, firstName: string, lastName: string): Promise<void> {
    this.changes.push(`save:${phoneNumber}:${firstName}:${lastName}`);
  }

  async deleteSavedContact(phoneNumber: string): Promise<void> {
    this.changes.push(`unsave:${phoneNumber}`);
  }

  channels: ChannelView[] = [];
  notes = new Map<string, string>();

  async listChannels(query?: string): Promise<readonly ChannelView[]> {
    return query === undefined
      ? this.channels
      : this.channels.filter((item) => item.name.includes(query));
  }

  async getChannelByInvite(code: string): Promise<ChannelView> {
    const found = this.channels[0];
    if (code !== "ChannelCode123" || found === undefined) {
      throw new NotFoundError("This channel invite is not valid.");
    }
    return found;
  }

  async followChannel(channelId: string, follow: boolean): Promise<void> {
    this.changes.push(`follow:${channelId}:${follow}`);
  }

  async createChannel(
    name: string,
    description: string | undefined,
  ): Promise<{ readonly channelId: string; readonly inviteLink: string | null }> {
    this.changes.push(`channel:${name}:${description ?? ""}`);
    return {
      channelId: "555@newsletter",
      inviteLink: "https://whatsapp.com/channel/ChannelCode123",
    };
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
    const { picture, ...rest } = changes;
    const shown = picture === undefined ? rest : { ...rest, picture: picture.data.length };
    this.changes.push(`update-channel:${channelId}:${JSON.stringify(shown)}`);
  }

  async manageChannelAdmin(
    channelId: string,
    action: ChannelAdminAction,
    contactId: string | null,
  ): Promise<void> {
    this.changes.push(`channel-admin:${channelId}:${action}:${contactId}`);
  }

  async deleteChannel(channelId: string): Promise<void> {
    this.changes.push(`delete-channel:${channelId}`);
  }

  async deleteStatus(messageId: string): Promise<void> {
    this.changes.push(`delete-status:${messageId}`);
  }

  async deleteChat(chatId: string, clearOnly: boolean): Promise<void> {
    await this.getChat(chatId);
    this.changes.push(`${clearOnly ? "clear" : "delete"}-chat:${chatId}`);
  }

  async getCustomerNote(chatId: string): Promise<string | null> {
    return this.notes.get(chatId) ?? null;
  }

  async setCustomerNote(chatId: string, note: string): Promise<void> {
    this.notes.set(chatId, note);
  }

  async #groupOf(chatId: string): Promise<void> {
    if (!(await this.getChat(chatId)).isGroup) {
      throw new AccountError("This chat is not a group.");
    }
  }

  /** Message IDs that contain "missing" do not exist. */
  #known(messageId: string): void {
    if (messageId.includes("missing")) {
      throw new NotFoundError("WhatsApp Web has no message with this ID for this account.");
    }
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
  return {
    start: async () => undefined,
    stop: async () => undefined,
    logout: async () => undefined,
    // A pairing code in WhatsApp's format: eight letters and digits.
    requestPairingCode: async () => "ABCD1234",
    port,
  };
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
