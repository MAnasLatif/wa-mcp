import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import type { AccountManager } from "../accounts/account-manager.js";
import type { Logger } from "../logging/logger.js";
import type { OwnerCheck } from "../owner-check/owner-check.js";
import {
  gatePage,
  sessionCookie,
  sessionOf,
  typedPin,
  wantsPin,
} from "../owner-check/owner-check-page.js";
import { readSmallBody } from "../server/form.js";
import { PAGE_HEADERS } from "../server/html-page.js";
import { parseJson } from "../storage/json-file.js";
import { type ClientGrant, SCOPES, scopesOf } from "./client-access.js";
import { type ConsentView, consentPage, oauthErrorPage } from "./consent-page.js";
import type { IssuedTokens, OAuthStore, RegisteredClient } from "./oauth-store.js";

export type OAuthHandler = (
  path: string,
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<void>;

const MAX_BODY_BYTES = 16 * 1024;
const REQUEST_LIFETIME_MS = 10 * 60 * 1000;
const MAX_REQUESTS = 100;
const ATTEMPTS_PER_REQUEST = 5;

/** Anyone can register a client, and each registration is written to the volume. */
const REGISTRATIONS_PER_HOUR = 30;
const HOUR_MS = 60 * 60 * 1000;

const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Schemes that a browser would run, or that could reach files, are never redirect targets. */
export function isRedirectUri(value: string): boolean {
  if (value.length > 2000 || !URL.canParse(value)) {
    return false;
  }
  const url = new URL(value);
  if (url.hash !== "" || value.includes("#") || url.username !== "" || url.password !== "") {
    return false;
  }
  // The host becomes part of a response header, where these would start another rule.
  if (/[;,'"\s]/.test(url.host)) {
    return false;
  }
  if (url.protocol === "https:") {
    return true;
  }
  if (url.protocol === "http:") {
    return LOOPBACK.has(url.hostname);
  }
  // A scheme that belongs to an app has a dot, like com.example.app (RFC 8252, section 7.1).
  return /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+:$/.test(url.protocol);
}

const registrationSchema = z.object({
  redirect_uris: z.array(z.string().refine(isRedirectUri)).min(1).max(5),
  client_name: z.string().trim().min(1).max(100).default("Unnamed client"),
  token_endpoint_auth_method: z
    .enum(["none", "client_secret_basic", "client_secret_post"])
    .default("client_secret_basic"),
});

interface PendingRequest {
  readonly client: RegisteredClient;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly state: string | null;
  readonly wantsWrite: boolean;
  readonly wantsManage: boolean;
  readonly expiresAt: number;
  attempts: number;
}

export interface OAuthOptions {
  readonly store: OAuthStore;
  readonly accounts: AccountManager;
  readonly publicUrl: URL;
  /** Opens the consent page only for the browser that typed the PIN from the owner's WhatsApp. */
  readonly check: OwnerCheck;
  /** Tells the owner in WhatsApp that an app was allowed. */
  readonly onClientApproved?: (approval: ClientApproval) => void;
  readonly logger: Logger;
  readonly now?: () => number;
}

/** An app that the owner allowed, for the alert in WhatsApp. */
export interface ClientApproval {
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectHost: string;
  readonly grant: ClientGrant;
  /** The account that got the PIN. */
  readonly pinAccountId: string | undefined;
}

export const RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/mcp";

export function isOAuthPath(path: string): boolean {
  return path.startsWith("/oauth/") || path.startsWith("/.well-known/oauth-");
}

/**
 * The authorization server for this server's own clients, as the MCP authorization
 * specification describes it. Only the owner grants anything: the consent page shows its choices
 * only to the browser that typed the PIN from the owner's WhatsApp.
 */
export function createOAuthHandler(options: OAuthOptions): OAuthHandler {
  const { store, accounts, publicUrl, check, logger } = options;
  const onClientApproved = options.onClientApproved ?? (() => undefined);
  const keyOf = (id: string) => `consent:${id}`;
  const now = options.now ?? Date.now;
  const issuer = publicUrl.origin;
  const resource = `${issuer}/mcp`;
  const requests = new Map<string, PendingRequest>();
  let registrations: number[] = [];

  const json = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      // Clients that run in a browser read these answers. Nothing here depends on cookies.
      "access-control-allow-origin": "*",
    });
    response.end(JSON.stringify(body));
  };
  const fail = (response: ServerResponse, status: number, error: string, description: string) =>
    json(response, status, { error, error_description: description });

  /**
   * A browser follows the redirect after the form only when the policy of the page names its
   * target, so this one page also allows the address that the client registered.
   */
  const html = (
    response: ServerResponse,
    status: number,
    body: string,
    target?: string,
    headers: Readonly<Record<string, string>> = {},
  ) => {
    const policy = PAGE_HEADERS["content-security-policy"] ?? "";
    response.writeHead(status, {
      ...PAGE_HEADERS,
      ...headers,
      "content-security-policy":
        target === undefined
          ? policy
          : policy.replace("form-action 'self'", `form-action 'self' ${formTarget(target)}`),
    });
    response.end(body);
  };

  const redirect = (
    response: ServerResponse,
    request: Pick<PendingRequest, "redirectUri" | "state">,
    parameters: Readonly<Record<string, string>>,
  ) => {
    const url = new URL(request.redirectUri);
    for (const [name, value] of Object.entries(parameters)) {
      url.searchParams.set(name, value);
    }
    if (request.state !== null) {
      url.searchParams.set("state", request.state);
    }
    // Names this server, so that a client never sends the code to another one (RFC 9207).
    url.searchParams.set("iss", issuer);
    response.writeHead(303, { location: url.href, ...PAGE_HEADERS });
    response.end();
  };

  const isResource = (value: string | null) =>
    value === null || value === resource || value === issuer || value === `${issuer}/`;

  const protectedResource = () => ({
    resource,
    authorization_servers: [issuer],
    scopes_supported: SCOPES,
    bearer_methods_supported: ["header"],
  });

  const authorizationServer = () => ({
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    scopes_supported: SCOPES,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
    revocation_endpoint_auth_methods_supported: [
      "none",
      "client_secret_basic",
      "client_secret_post",
    ],
    code_challenge_methods_supported: ["S256"],
    authorization_response_iss_parameter_supported: true,
  });

  const register = async (request: IncomingMessage, response: ServerResponse) => {
    registrations = registrations.filter((at) => at > now() - HOUR_MS);
    if (registrations.length >= REGISTRATIONS_PER_HOUR) {
      fail(response, 429, "temporarily_unavailable", "Too many registrations. Try again later.");
      return;
    }
    const body = await readSmallBody(request, MAX_BODY_BYTES);
    const parsed = registrationSchema.safeParse(body === undefined ? undefined : parseJson(body));
    if (!parsed.success) {
      const isRedirect = parsed.error.issues.some(({ path }) => path[0] === "redirect_uris");
      fail(
        response,
        400,
        isRedirect ? "invalid_redirect_uri" : "invalid_client_metadata",
        isRedirect
          ? "Give one to five redirect_uris with https, a loopback address or an app's own scheme."
          : "The client metadata is not valid.",
      );
      return;
    }
    const { redirect_uris, client_name, token_endpoint_auth_method } = parsed.data;
    registrations.push(now());
    const registered = store.register(
      client_name,
      redirect_uris,
      token_endpoint_auth_method !== "none",
    );
    if (registered === undefined) {
      fail(response, 503, "temporarily_unavailable", "Too many clients. Revoke one first.");
      return;
    }
    logger.info("oauth.client_registered", { clientId: registered.client.id });
    json(response, 201, {
      client_id: registered.client.id,
      client_id_issued_at: Math.floor(registered.client.createdAt / 1000),
      client_name,
      redirect_uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method,
      ...(registered.secret === undefined
        ? {}
        : { client_secret: registered.secret, client_secret_expires_at: 0 }),
    });
  };

  const view = (id: string, request: PendingRequest): ConsentView => ({
    requestId: id,
    clientName: request.client.name,
    redirectHost: targetName(request.redirectUri),
    accounts: accounts.list(),
    wantsWrite: request.wantsWrite,
    wantsManage: request.wantsManage,
  });

  /**
   * Before the PIN, the page names only the app, which the app chose itself, and where the
   * browser goes afterwards: the accounts and permissions appear after the PIN.
   */
  const gate = (id: string, request: PendingRequest, message?: string) =>
    gatePage({
      title: "Connect an app to WhatsApp",
      intro: `The app ${request.client.name} (${targetName(request.redirectUri)}) asks to use your WhatsApp. Continue only if you are connecting it yourself right now.`,
      mode: check.mode(keyOf(id)),
      action: "/oauth/authorize",
      hidden: { request: id },
      cancel: { name: "decision", value: "deny", label: "Don't allow" },
      ...(message === undefined ? {} : { message }),
    });

  const startAuthorization = (query: URLSearchParams, response: ServerResponse) => {
    const client = store.client(query.get("client_id") ?? "");
    const redirectUri = query.get("redirect_uri");
    // Until both are known to belong together, an answer must not leave this server.
    if (client === undefined) {
      html(response, 400, oauthErrorPage("The client is unknown. Connect it again."));
      return;
    }
    if (redirectUri === null || !client.redirectUris.includes(redirectUri)) {
      html(response, 400, oauthErrorPage("The client's address is not the one it registered."));
      return;
    }
    const target = { redirectUri, state: query.get("state") };
    const refuse = (error: string, description: string) =>
      redirect(response, target, { error, error_description: description });
    const codeChallenge = query.get("code_challenge") ?? "";
    if (query.get("response_type") !== "code") {
      refuse("unsupported_response_type", "Only response_type code is supported.");
    } else if (
      query.get("code_challenge_method") !== "S256" ||
      !CHALLENGE_PATTERN.test(codeChallenge)
    ) {
      refuse("invalid_request", "PKCE with the method S256 is required.");
    } else if (query.getAll("resource").some((value) => !isResource(value))) {
      refuse("invalid_target", "This server protects another resource.");
    } else {
      for (const [id, { expiresAt }] of requests) {
        if (expiresAt <= now() || requests.size >= MAX_REQUESTS) {
          requests.delete(id);
        }
      }
      const scopes = (query.get("scope") ?? "").split(" ");
      const id = randomBytes(32).toString("base64url");
      const pending: PendingRequest = {
        client,
        redirectUri,
        codeChallenge,
        state: query.get("state"),
        wantsWrite: scopes.includes("wa.write"),
        wantsManage: scopes.includes("wa.manage"),
        expiresAt: now() + REQUEST_LIFETIME_MS,
        attempts: 0,
      };
      requests.set(id, pending);
      html(response, 200, gate(id, pending), redirectUri);
    }
  };

  /** What the owner chose, or why the choice is not complete. */
  const chosenGrant = (form: URLSearchParams): ClientGrant | string => {
    const chosen = [...new Set(form.getAll("account"))];
    const known = accounts.list().map(({ id }) => id);
    const manage = form.get("manage") === "yes";
    // A manager can add accounts and remove any of them, so it gets all of them. With no
    // account yet, the page offers none to choose, and the client gets those added later.
    const all = manage || chosen.includes("all") || known.length === 0;
    if (!all && (chosen.length === 0 || chosen.some((id) => !known.includes(id)))) {
      return "Choose which WhatsApp it may use.";
    }
    const level = form.get("level");
    if (level !== "read" && level !== "write") {
      return "Choose whether it may only read, or also send.";
    }
    // The account it reads when it names none: the only one it can use, and otherwise none,
    // so that it asks. The client can change it with wa_set_default_account.
    const usable = all ? known : chosen;
    const defaultAccount = usable.length === 1 ? (usable[0] ?? null) : null;
    return { accounts: all ? "all" : chosen, level, manage, defaultAccount };
  };

  const decide = async (request: IncomingMessage, response: ServerResponse) => {
    const body = await readSmallBody(request, MAX_BODY_BYTES);
    if (body === undefined) {
      html(response, 413, oauthErrorPage("The form is too large."));
      return;
    }
    const form = new URLSearchParams(body);
    const id = form.get("request") ?? "";
    const pending = requests.get(id);
    if (pending === undefined || pending.expiresAt <= now()) {
      requests.delete(id);
      check.end(keyOf(id));
      html(response, 404, oauthErrorPage("This request expired. Connect the client again."));
      return;
    }
    const key = keyOf(id);
    const verified = check.verified(key, sessionOf(request, key));
    const show = (status: number, body: string, headers?: Readonly<Record<string, string>>) =>
      html(response, status, body, pending.redirectUri, headers);
    const decision = form.get("decision");
    // Denying only refuses, so it needs no PIN.
    if (decision === "deny") {
      requests.delete(id);
      check.end(key);
      redirect(response, pending, { error: "access_denied" });
      return;
    }
    if (verified === undefined) {
      if (wantsPin(form)) {
        const sent = await check.sendPin(key, form.get("pin_account") ?? "", {
          what: `the page that connects the app "${pending.client.name}" (${targetName(pending.redirectUri)})`,
        });
        show(
          sent.kind === "sent" ? 200 : 400,
          gate(id, pending, sent.kind === "sent" ? undefined : sent.message),
        );
        return;
      }
      const pin = typedPin(form);
      if (pin === undefined) {
        show(403, gate(id, pending, "Confirm with a PIN from your WhatsApp first."));
        return;
      }
      const result = check.confirm(key, pin);
      if (result.kind === "problem") {
        show(400, gate(id, pending, result.message));
        return;
      }
      if (result.kind === "wrong") {
        pending.attempts += 1;
        if (pending.attempts >= ATTEMPTS_PER_REQUEST) {
          requests.delete(id);
          check.end(key);
          show(403, oauthErrorPage("Too many wrong PINs for this request. Connect the app again."));
          return;
        }
        show(
          403,
          gate(
            id,
            pending,
            `Wrong PIN. ${ATTEMPTS_PER_REQUEST - pending.attempts} tries are left.`,
          ),
        );
        return;
      }
      show(200, consentPage(view(id, pending)), {
        "set-cookie": sessionCookie(key, result.session, "/oauth/authorize"),
      });
      return;
    }
    if (decision !== "approve") {
      show(400, consentPage(view(id, pending), "Choose Allow or Don't allow."));
      return;
    }
    const grant = chosenGrant(form);
    if (typeof grant === "string") {
      show(400, consentPage(view(id, pending), grant));
      return;
    }
    requests.delete(id);
    check.end(key);
    const { client, redirectUri, codeChallenge } = pending;
    logger.info("oauth.client_approved", { clientId: client.id });
    onClientApproved({
      clientId: client.id,
      clientName: client.name,
      redirectHost: targetName(redirectUri),
      grant,
      pinAccountId: verified.pinAccountId,
    });
    redirect(response, pending, {
      code: store.createCode(client.id, redirectUri, codeChallenge, grant),
    });
  };

  /** The client of a request to the token or revocation endpoint, once it proved itself. */
  const authenticate = (request: IncomingMessage, form: URLSearchParams) => {
    const basic = /^Basic ([A-Za-z0-9+/]+=*)$/i.exec(request.headers.authorization ?? "")?.[1];
    let id = form.get("client_id");
    let secret = form.get("client_secret") ?? undefined;
    if (basic !== undefined) {
      const text = Buffer.from(basic, "base64").toString("utf8");
      const colon = text.indexOf(":");
      id = colon < 0 ? null : text.slice(0, colon);
      secret = colon < 0 ? undefined : text.slice(colon + 1);
    }
    const client = store.client(id ?? "");
    return client !== undefined && store.secretMatches(client, secret) ? client : undefined;
  };

  const exchange = (client: RegisteredClient, form: URLSearchParams): IssuedTokens | undefined => {
    if (form.get("grant_type") === "refresh_token") {
      return store.refresh(form.get("refresh_token") ?? "", client.id);
    }
    const verifier = form.get("code_verifier") ?? "";
    return VERIFIER_PATTERN.test(verifier)
      ? store.exchangeCode(
          form.get("code") ?? "",
          client.id,
          form.get("redirect_uri") ?? "",
          verifier,
        )
      : undefined;
  };

  const token = async (request: IncomingMessage, response: ServerResponse) => {
    const body = await readSmallBody(request, MAX_BODY_BYTES);
    const form = new URLSearchParams(body ?? "");
    const client = authenticate(request, form);
    if (client === undefined) {
      fail(response, 401, "invalid_client", "The client is unknown or did not prove itself.");
      return;
    }
    const kind = form.get("grant_type");
    if (kind !== "authorization_code" && kind !== "refresh_token") {
      fail(response, 400, "unsupported_grant_type", "Use a code or a refresh token.");
      return;
    }
    if (form.getAll("resource").some((value) => !isResource(value))) {
      fail(response, 400, "invalid_target", "This server protects another resource.");
      return;
    }
    const tokens = exchange(client, form);
    if (tokens === undefined) {
      fail(response, 400, "invalid_grant", "The code or token is not valid any more.");
      return;
    }
    json(response, 200, {
      access_token: tokens.accessToken,
      token_type: "Bearer",
      expires_in: tokens.expiresInSeconds,
      refresh_token: tokens.refreshToken,
      scope: scopesOf(tokens.grant).join(" "),
    });
  };

  const revoke = async (request: IncomingMessage, response: ServerResponse) => {
    const body = await readSmallBody(request, MAX_BODY_BYTES);
    const form = new URLSearchParams(body ?? "");
    const client = authenticate(request, form);
    if (client === undefined) {
      fail(response, 401, "invalid_client", "The client is unknown or did not prove itself.");
      return;
    }
    store.revokeToken(form.get("token") ?? "", client.id);
    // The answer is the same for a token that never existed (RFC 7009, section 2.2).
    json(response, 200, {});
  };

  return async (path, request, response) => {
    const method = request.method ?? "";
    const query = new URL(request.url ?? "/", issuer).searchParams;
    if (method === "OPTIONS") {
      response.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST",
        "access-control-allow-headers": "authorization, content-type, mcp-protocol-version",
      });
      response.end();
    } else if (
      method === "GET" &&
      (path === RESOURCE_METADATA_PATH || path === "/.well-known/oauth-protected-resource")
    ) {
      json(response, 200, protectedResource());
    } else if (method === "GET" && path === "/.well-known/oauth-authorization-server") {
      json(response, 200, authorizationServer());
    } else if (method === "GET" && path === "/oauth/authorize") {
      startAuthorization(query, response);
    } else if (method === "POST" && path === "/oauth/authorize") {
      await decide(request, response);
    } else if (method === "POST" && path === "/oauth/register") {
      await register(request, response);
    } else if (method === "POST" && path === "/oauth/token") {
      await token(request, response);
    } else if (method === "POST" && path === "/oauth/revoke") {
      await revoke(request, response);
    } else {
      fail(response, 404, "not_found", "Not found.");
    }
  };
}

/** The part of a redirect address that the page's policy has to name. */
function formTarget(redirectUri: string): string {
  const url = new URL(redirectUri);
  return url.protocol === "https:" || url.protocol === "http:" ? url.origin : url.protocol;
}

function targetName(redirectUri: string): string {
  const url = new URL(redirectUri);
  return url.host === "" ? url.protocol : url.host;
}
