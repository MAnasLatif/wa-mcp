import type { IncomingMessage, ServerResponse } from "node:http";
import type { AccountManager } from "../accounts/account-manager.js";
import { PAGE_HEADERS } from "../server/html-page.js";
import { SIGN_IN_TOKEN_PATTERN, type SignInLinks } from "./sign-in-links.js";
import { signInPage, unknownSignInPage } from "./sign-in-page.js";

export type SignInHandler = (
  token: string,
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<void>;

function send(response: ServerResponse, status: number, html: string, isHead: boolean): void {
  response.writeHead(status, PAGE_HEADERS);
  response.end(isHead ? undefined : html);
}

/**
 * Serves the sign-in page of an account. The link is the only credential, so it works on any
 * device, and it ends at the sign-in, so that a copy of it is useless afterwards.
 */
export function createSignInHandler(links: SignInLinks, manager: AccountManager): SignInHandler {
  return async (token, request, response) => {
    const isHead = request.method === "HEAD";
    if (request.method !== "GET" && !isHead) {
      response.setHeader("allow", "GET, HEAD");
      send(response, 405, unknownSignInPage(), false);
      return;
    }
    const link = SIGN_IN_TOKEN_PATTERN.test(token) ? links.resolve(token) : undefined;
    const account = manager.list().find((summary) => summary.id === link?.accountId);
    if (link === undefined || account === undefined) {
      // The account may have been removed since the link was made.
      send(response, 404, unknownSignInPage(), isHead);
      return;
    }
    const state = await manager.waitForSignIn(account.id, 0);
    const html = await signInPage(account.name, state, link.expiresAt);
    if (state.kind === "connected") {
      links.revoke(token);
    }
    send(response, 200, html, isHead);
  };
}
