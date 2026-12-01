import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { isMissing } from "../storage/account-store.js";
import { parseJson, writeJsonFile } from "../storage/json-file.js";
import {
  type ClientAccess,
  type ClientGrant,
  STATIC_CLIENT_ID,
  staticAccess,
} from "./client-access.js";

const FILE_NAME = "oauth.json";

export const CODE_LIFETIME_MS = 60 * 1000;
export const ACCESS_TOKEN_LIFETIME_MS = 60 * 60 * 1000;
export const REFRESH_TOKEN_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/** Anyone can register a client, so the list is bounded, and only unused ones make room. */
export const MAX_CLIENTS = 100;

const MAX_CODES = 100;
const MAX_ACCESS_TOKENS = 1_000;

/** A token of 32 random bytes in base64url. */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Tokens are long and random, so a plain hash is enough to keep them out of the file. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

const clientSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  redirectUris: z.array(z.string()),
  /** Present for a client that proves itself with a secret at the token endpoint. */
  secretHash: z.string().optional(),
  createdAt: z.number(),
});

const grantSchema = z.strictObject({
  clientId: z.string(),
  accounts: z.union([z.literal("all"), z.array(z.string())]),
  level: z.enum(["read", "write"]),
  manage: z.boolean(),
  defaultAccount: z.string().nullable(),
  refreshHash: z.string(),
  /** The refresh token before the last rotation. Using it again means that it leaked. */
  previousRefreshHash: z.string().nullable(),
  refreshExpiresAt: z.number(),
  createdAt: z.number(),
});

const fileSchema = z.strictObject({
  version: z.literal(1),
  clients: z.array(clientSchema),
  grants: z.array(grantSchema),
  /** The default account of clients that use MCP_ACCESS_TOKEN. */
  staticDefaultAccount: z.string().nullable(),
});

export type RegisteredClient = z.output<typeof clientSchema>;
type StoredGrant = z.output<typeof grantSchema>;

/** What the owner approved, waiting to be exchanged for tokens once. */
interface PendingCode {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly grant: ClientGrant;
  readonly expiresAt: number;
  isUsed: boolean;
}

export interface IssuedTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresInSeconds: number;
  readonly grant: ClientGrant;
}

export type LoadOutcome =
  | { readonly kind: "loaded"; readonly clients: number; readonly grants: number }
  | { readonly kind: "damaged"; readonly movedTo: string };

/**
 * The registered clients, what the owner allowed each, and their tokens. Clients, grants and
 * refresh token hashes live in one file on the data volume; codes and access tokens only in
 * memory, because they are short-lived and a client refreshes after a restart.
 */
export class OAuthStore {
  readonly #directory: string;
  readonly #now: () => number;
  readonly #onSaveFailed: () => void;
  readonly #clients = new Map<string, RegisteredClient>();
  readonly #grants = new Map<string, StoredGrant>();
  readonly #codes = new Map<string, PendingCode>();
  readonly #accessTokens = new Map<string, { clientId: string; expiresAt: number }>();
  #staticDefaultAccount: string | null = null;
  #saving: Promise<void> = Promise.resolve();
  #isWaiting = false;

  constructor(directory: string, onSaveFailed: () => void, now: () => number = Date.now) {
    this.#directory = directory;
    this.#onSaveFailed = onSaveFailed;
    this.#now = now;
  }

  async load(): Promise<LoadOutcome> {
    let text: string;
    try {
      text = await readFile(join(this.#directory, FILE_NAME), "utf8");
    } catch (error) {
      if (isMissing(error)) {
        return { kind: "loaded", clients: 0, grants: 0 };
      }
      throw error;
    }
    const parsed = fileSchema.safeParse(parseJson(text));
    if (!parsed.success) {
      const movedTo = `${FILE_NAME}.damaged-${this.#now()}`;
      await rename(join(this.#directory, FILE_NAME), join(this.#directory, movedTo));
      return { kind: "damaged", movedTo };
    }
    for (const client of parsed.data.clients) {
      this.#clients.set(client.id, client);
    }
    for (const grant of parsed.data.grants) {
      this.#grants.set(grant.clientId, grant);
    }
    this.#staticDefaultAccount = parsed.data.staticDefaultAccount;
    return { kind: "loaded", clients: this.#clients.size, grants: this.#grants.size };
  }

  /** Waits for the last write, so that the next server reads the current file. */
  async settle(): Promise<void> {
    await this.#saving;
  }

  /** Registers a client, or returns undefined when every place is taken by a client in use. */
  register(
    name: string,
    redirectUris: readonly string[],
    withSecret: boolean,
  ): { readonly client: RegisteredClient; readonly secret?: string } | undefined {
    if (this.#clients.size >= MAX_CLIENTS) {
      // The oldest client that the owner never approved makes room.
      const unused = [...this.#clients.values()]
        .filter(({ id }) => !this.#grants.has(id))
        .sort((left, right) => left.createdAt - right.createdAt)[0];
      if (unused === undefined) {
        return undefined;
      }
      this.#clients.delete(unused.id);
    }
    const secret = withSecret ? newToken() : undefined;
    const client: RegisteredClient = {
      id: `client_${randomBytes(16).toString("hex")}`,
      name,
      redirectUris: [...redirectUris],
      ...(secret === undefined ? {} : { secretHash: hashToken(secret) }),
      createdAt: this.#now(),
    };
    this.#clients.set(client.id, client);
    this.#save();
    return secret === undefined ? { client } : { client, secret };
  }

  client(id: string): RegisteredClient | undefined {
    return this.#clients.get(id);
  }

  /** Whether a client that has a secret presented it. A public client has none to present. */
  secretMatches(client: RegisteredClient, secret: string | undefined): boolean {
    if (client.secretHash === undefined) {
      return true;
    }
    return (
      secret !== undefined &&
      timingSafeEqual(Buffer.from(hashToken(secret)), Buffer.from(client.secretHash))
    );
  }

  /**
   * The clients that the owner approved, newest first, with when each last renewed its sign-in
   * and when its permission ends unless it is used again.
   */
  approvedClients(): ReadonlyArray<
    RegisteredClient & {
      readonly grant: ClientGrant;
      readonly approvedAt: number;
      readonly lastRenewedAt: number;
      readonly endsIfUnusedAt: number;
    }
  > {
    return [...this.#grants.values()]
      .sort((left, right) => right.createdAt - left.createdAt)
      .flatMap((grant) => {
        const client = this.#clients.get(grant.clientId);
        return client === undefined
          ? []
          : [
              {
                ...client,
                grant: grantOf(grant),
                approvedAt: grant.createdAt,
                // Each renewal sets a new end, so the end tells when the last renewal was.
                lastRenewedAt: grant.refreshExpiresAt - REFRESH_TOKEN_LIFETIME_MS,
                endsIfUnusedAt: grant.refreshExpiresAt,
              },
            ];
      });
  }

  /** Takes every permission and token from a client, so that it must ask the owner again. */
  revoke(clientId: string): boolean {
    for (const [hash, token] of this.#accessTokens) {
      if (token.clientId === clientId) {
        this.#accessTokens.delete(hash);
      }
    }
    for (const [hash, code] of this.#codes) {
      if (code.clientId === clientId) {
        this.#codes.delete(hash);
      }
    }
    if (!this.#grants.delete(clientId)) {
      return false;
    }
    this.#save();
    return true;
  }

  /** What the owner approved, as a code that the client exchanges once within a minute. */
  createCode(
    clientId: string,
    redirectUri: string,
    codeChallenge: string,
    grant: ClientGrant,
  ): string {
    this.#dropExpired(this.#codes, MAX_CODES);
    const code = newToken();
    this.#codes.set(hashToken(code), {
      clientId,
      redirectUri,
      codeChallenge,
      grant,
      expiresAt: this.#now() + CODE_LIFETIME_MS,
      isUsed: false,
    });
    return code;
  }

  /**
   * Exchanges a code for tokens, at most once. The verifier proves that the same client asked
   * for it, because only a client that knows it could compute the challenge. A second use means
   * that the code leaked, so the client loses its permissions (RFC 6749, section 4.1.2).
   */
  exchangeCode(
    code: string,
    clientId: string,
    redirectUri: string,
    verifier: string,
  ): IssuedTokens | undefined {
    const pending = this.#codes.get(hashToken(code));
    if (pending === undefined || pending.expiresAt <= this.#now()) {
      return undefined;
    }
    if (pending.isUsed) {
      this.revoke(pending.clientId);
      return undefined;
    }
    // Right or wrong, one try uses the code up, so that nobody can guess the verifier.
    pending.isUsed = true;
    if (
      pending.clientId !== clientId ||
      pending.redirectUri !== redirectUri ||
      pending.codeChallenge !== hashToken(verifier)
    ) {
      return undefined;
    }
    const refreshToken = newToken();
    this.#grants.set(clientId, {
      clientId,
      ...pending.grant,
      accounts: pending.grant.accounts === "all" ? "all" : [...pending.grant.accounts],
      refreshHash: hashToken(refreshToken),
      previousRefreshHash: null,
      refreshExpiresAt: this.#now() + REFRESH_TOKEN_LIFETIME_MS,
      createdAt: this.#now(),
    });
    this.#save();
    return this.#issue(clientId, refreshToken, pending.grant);
  }

  /**
   * Exchanges a refresh token for new tokens. The old one stops working, and using it again
   * means that someone else has it, so the client loses its permissions.
   */
  refresh(refreshToken: string, clientId: string): IssuedTokens | undefined {
    const grant = this.#grants.get(clientId);
    const hash = hashToken(refreshToken);
    if (grant === undefined) {
      return undefined;
    }
    if (hash === grant.previousRefreshHash) {
      this.revoke(clientId);
      return undefined;
    }
    if (hash !== grant.refreshHash || grant.refreshExpiresAt <= this.#now()) {
      return undefined;
    }
    const next = newToken();
    grant.previousRefreshHash = grant.refreshHash;
    grant.refreshHash = hashToken(next);
    grant.refreshExpiresAt = this.#now() + REFRESH_TOKEN_LIFETIME_MS;
    this.#save();
    return this.#issue(clientId, next, grantOf(grant));
  }

  /** Ends a token that its client no longer needs. Both kinds end the client's sign-in. */
  revokeToken(token: string, clientId: string): void {
    const hash = hashToken(token);
    const grant = this.#grants.get(clientId);
    const isRefresh = grant !== undefined && grant.refreshHash === hash;
    const isAccess = this.#accessTokens.get(hash)?.clientId === clientId;
    if (isRefresh) {
      this.revoke(clientId);
    } else if (isAccess) {
      this.#accessTokens.delete(hash);
    }
  }

  /** The client of a valid access token, or undefined. */
  clientOfAccessToken(token: string): string | undefined {
    const entry = this.#accessTokens.get(hashToken(token));
    if (entry === undefined || entry.expiresAt <= this.#now()) {
      return undefined;
    }
    return this.#grants.has(entry.clientId) ? entry.clientId : undefined;
  }

  /** What a client may do now. A revoked client has no access. */
  accessOf(clientId: string): ClientAccess | undefined {
    const grant = this.#grants.get(clientId);
    return grant === undefined ? undefined : { clientId, ...grantOf(grant) };
  }

  staticAccess(): ClientAccess {
    return staticAccess(this.#staticDefaultAccount);
  }

  /** Sets the account that a client reads when it names none. */
  setDefaultAccount(clientId: string, accountId: string | null): void {
    const grant = this.#grants.get(clientId);
    if (clientId === STATIC_CLIENT_ID) {
      this.#staticDefaultAccount = accountId;
    } else if (grant !== undefined) {
      grant.defaultAccount = accountId;
    }
    this.#save();
  }

  /** Removes an account that no longer exists from every grant. */
  forgetAccount(accountId: string): void {
    for (const grant of this.#grants.values()) {
      if (grant.accounts !== "all") {
        grant.accounts = grant.accounts.filter((id) => id !== accountId);
      }
      if (grant.defaultAccount === accountId) {
        grant.defaultAccount = null;
      }
    }
    if (this.#staticDefaultAccount === accountId) {
      this.#staticDefaultAccount = null;
    }
    this.#save();
  }

  #issue(clientId: string, refreshToken: string, grant: ClientGrant): IssuedTokens {
    this.#dropExpired(this.#accessTokens, MAX_ACCESS_TOKENS);
    const accessToken = newToken();
    this.#accessTokens.set(hashToken(accessToken), {
      clientId,
      expiresAt: this.#now() + ACCESS_TOKEN_LIFETIME_MS,
    });
    return {
      accessToken,
      refreshToken,
      expiresInSeconds: ACCESS_TOKEN_LIFETIME_MS / 1000,
      grant,
    };
  }

  /** Drops expired entries, then the oldest ones while the map is full. */
  #dropExpired(entries: Map<string, { readonly expiresAt: number }>, limit: number): void {
    const now = this.#now();
    for (const [key, { expiresAt }] of entries) {
      if (expiresAt <= now || entries.size >= limit) {
        entries.delete(key);
      }
    }
  }

  /**
   * Writes the newest state. Changes that arrive while a write waits share it, so that many
   * registrations cannot queue many writes. A failed write never stops the server.
   */
  #save(): void {
    if (this.#isWaiting) {
      return;
    }
    this.#isWaiting = true;
    this.#saving = this.#saving
      .then(() => {
        this.#isWaiting = false;
        return writeJsonFile(this.#directory, FILE_NAME, {
          version: 1,
          clients: [...this.#clients.values()],
          grants: [...this.#grants.values()],
          staticDefaultAccount: this.#staticDefaultAccount,
        });
      })
      .catch(() => this.#onSaveFailed());
  }
}

function grantOf(grant: StoredGrant): ClientGrant {
  const { accounts, level, manage, defaultAccount } = grant;
  return { accounts, level, manage, defaultAccount };
}
