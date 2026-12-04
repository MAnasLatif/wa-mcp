import type { IncomingMessage, ServerResponse } from "node:http";
import type { AccountManager } from "../accounts/account-manager.js";
import { AccountError } from "../accounts/errors.js";
import type { Logger } from "../logging/logger.js";
import { STATIC_CLIENT_ID } from "../oauth/client-access.js";
import { createAuthenticator } from "../server/access.js";
import { readSmallBody } from "../server/form.js";
import { parseJson } from "../storage/json-file.js";
import type { SignInLinks } from "./sign-in-links.js";

/** Where the command in the container asks for a sign-in link. */
export const LOCAL_SIGN_IN_PATH = "/local/sign-in";

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export type LocalSignInHandler = (
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<void>;

export interface LocalSignInOptions {
  readonly accounts: AccountManager;
  readonly links: SignInLinks;
  readonly publicUrl: URL;
  readonly accessToken: string;
  readonly logger: Logger;
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(body));
}

/**
 * Whether the request comes straight from this machine, as from the command in the container. A
 * proxy in front of the server adds a Forwarded header, so a request that passed one is refused
 * even when the proxy runs on this machine.
 */
function isLocal(request: IncomingMessage): boolean {
  const { headers } = request;
  return (
    LOOPBACK.has(request.socket.remoteAddress ?? "") &&
    headers.forwarded === undefined &&
    headers["x-forwarded-for"] === undefined &&
    headers["x-real-ip"] === undefined
  );
}

/**
 * Gives a sign-in link for an account, so that the owner can connect the first account before
 * any app is connected: an app can only be allowed with a PIN, and a PIN needs a connected
 * account. Only a command on the server itself reaches it, with the server's access token, which
 * already allows the same through the MCP tools.
 */
export function createLocalSignInHandler(options: LocalSignInOptions): LocalSignInHandler {
  const { accounts, links, publicUrl, logger } = options;
  const authenticate = createAuthenticator(options.accessToken);
  return async (request, response) => {
    if (!isLocal(request)) {
      json(response, 404, { error: "Not found." });
      return;
    }
    if (request.method !== "POST") {
      response.setHeader("allow", "POST");
      json(response, 405, { error: "Use POST." });
      return;
    }
    if (authenticate(request.headers.authorization)?.clientId !== STATIC_CLIENT_ID) {
      json(response, 401, { error: "The access token is wrong." });
      return;
    }
    const body = await readSmallBody(request, 1024);
    const parsed = body === undefined ? undefined : parseJson(body);
    const requested =
      typeof parsed === "object" && parsed !== null && "name" in parsed ? parsed.name : undefined;
    const name = typeof requested === "string" && requested.trim() !== "" ? requested : "Personal";
    try {
      const known = accounts
        .list()
        .find((account) => account.name.toLowerCase() === name.trim().toLowerCase());
      if (known?.status === "connected") {
        json(response, 200, { account_id: known.id, name: known.name, status: "connected" });
        return;
      }
      const account = known ?? accounts.add(name);
      await accounts.connect(account.id);
      const { token, expiresAt } = links.linkFor(account.id);
      logger.info("account.local_sign_in", { accountId: account.id });
      json(response, 200, {
        account_id: account.id,
        name: account.name,
        status: "waiting_for_sign_in",
        sign_in_url: new URL(`/sign-in/${token}`, publicUrl).href,
        expires_at: expiresAt.toISOString(),
      });
    } catch (error) {
      if (!(error instanceof AccountError)) {
        throw error;
      }
      json(response, 400, { error: error.message });
    }
  };
}
