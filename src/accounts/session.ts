import type { WhatsAppPort } from "./whatsapp-port.js";

/** Why a session ended without being asked to. */
export type CloseReason = "signed_out" | "sign_in_expired" | "conflict" | "connection_lost";

export interface SessionEvents {
  readonly onQrCode: (code: string) => void;
  readonly onSigningIn: () => void;
  readonly onReady: () => void;
  readonly onClosed: (reason: CloseReason) => void;
}

/** One connection of one account to WhatsApp. A stopped session is never started again. */
export interface WhatsAppSession {
  /** Resolves when the connection is open, and rejects when it cannot be opened. */
  start(): Promise<void>;
  /** Closes the connection and keeps the sign-in. Safe to call at any time, also more than once. */
  stop(): Promise<void>;
  /** Signs the account out of WhatsApp, deletes its sign-in and closes the connection. */
  logout(): Promise<void>;
  /** What the tools can do with the account. Usable once the session reported that it is ready. */
  readonly port: WhatsAppPort;
}

export type SessionFactory = (accountId: string, events: SessionEvents) => WhatsAppSession;
