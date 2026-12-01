/** Whether a client may only read, or also send and change. */
export type AccessLevel = "read" | "write";

/** What the owner allowed one client on the consent page. */
export interface ClientGrant {
  readonly accounts: "all" | readonly string[];
  readonly level: AccessLevel;
  /** Adding, connecting and removing accounts, signing them in, and managing clients. */
  readonly manage: boolean;
  /** The account that reading tools use when they name none. */
  readonly defaultAccount: string | null;
}

export interface ClientAccess extends ClientGrant {
  readonly clientId: string;
}

/** The client ID that stands for MCP_ACCESS_TOKEN, which only the owner hands out. */
export const STATIC_CLIENT_ID = "static-token";

export function staticAccess(defaultAccount: string | null): ClientAccess {
  return {
    clientId: STATIC_CLIENT_ID,
    accounts: "all",
    level: "write",
    manage: true,
    defaultAccount,
  };
}

export function mayUseAccount(access: ClientAccess, accountId: string): boolean {
  return access.accounts === "all" || access.accounts.includes(accountId);
}

export const SCOPES = ["wa.read", "wa.write", "wa.manage"] as const;

/** The scopes that describe a grant to the client. */
export function scopesOf(grant: ClientGrant): string[] {
  return [
    "wa.read",
    ...(grant.level === "write" ? ["wa.write"] : []),
    ...(grant.manage ? ["wa.manage"] : []),
  ];
}
