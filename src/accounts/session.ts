import type { MessageView, WhatsAppPort } from "./whatsapp-port.js";

/** Why a session ended without being asked to. */
export type CloseReason = "signed_out" | "sign_in_expired" | "conflict" | "connection_lost";

/** A new message that someone else sent to the account. */
export interface ReceivedMessage {
  readonly message: MessageView;
  /**
   * Every ID of the chat. WhatsApp names one person by a phone-number ID (`@c.us`) or by a
   * private ID (`@lid`), so a chat chosen under one may receive a message under the other. Asking
   * needs WhatsApp Web, so it happens only when a webhook needs it.
   */
  chatIds(): Promise<readonly string[]>;
}

export interface SessionEvents {
  readonly onQrCode: (code: string) => void;
  /** A new pairing code, which WhatsApp replaces about every three minutes. */
  readonly onPairingCode: (code: string) => void;
  readonly onSigningIn: () => void;
  readonly onReady: () => void;
  readonly onClosed: (reason: CloseReason) => void;
  /** A new message from someone else. The account's own messages and statuses are left out. */
  readonly onMessage: (received: ReceivedMessage) => void;
}

/** One connection of one account to WhatsApp. A stopped session is never started again. */
export interface WhatsAppSession {
  /** Resolves when the connection is open, and rejects when it cannot be opened. */
  start(): Promise<void>;
  /** Closes the connection and keeps the sign-in. Safe to call at any time, also more than once. */
  stop(): Promise<void>;
  /**
   * Asks WhatsApp for a code that the owner types on the phone instead of scanning the QR code.
   * The phone number has its country code and only digits.
   */
  requestPairingCode(phoneNumber: string): Promise<string>;
  /** Signs the account out of WhatsApp, deletes its sign-in and closes the connection. */
  logout(): Promise<void>;
  /** What the tools can do with the account. Usable once the session reported that it is ready. */
  readonly port: WhatsAppPort;
}

export type SessionFactory = (accountId: string, events: SessionEvents) => WhatsAppSession;
