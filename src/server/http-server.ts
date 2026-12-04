import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { hostHeaderValidation, originValidation, toNodeHandler } from "@modelcontextprotocol/node";
import type { AuthInfo, McpHttpHandler } from "@modelcontextprotocol/server";
import type { ApprovalHandler } from "../approvals/approval-route.js";
import type { Logger } from "../logging/logger.js";
import type { MediaHandler } from "../media/media-route.js";
import { isOAuthPath, type OAuthHandler, RESOURCE_METADATA_PATH } from "../oauth/oauth-route.js";
import type { DisableHandler } from "../owner-check/alerts.js";
import { LOCAL_SIGN_IN_PATH, type LocalSignInHandler } from "../sign-in/local-sign-in.js";
import type { SignInHandler } from "../sign-in/sign-in-route.js";
import type { SetupHandler } from "../webhooks/setup-route.js";
import { createAuthenticator } from "./access.js";
import { BRAND_FILES } from "./brand.js";
import { MAX_REQUEST_BYTES } from "./mcp-server.js";

const REQUEST_TIMEOUT_MS = 60_000;
const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];

export interface HttpServerOptions {
  readonly publicUrl: URL;
  readonly accessToken: string;
  /** Lets this computer connect without the public address. */
  readonly allowLocal: boolean;
  readonly handler: McpHttpHandler;
  readonly logger: Logger;
  /** Serves download links at /media/<token>. */
  readonly media?: MediaHandler;
  /** Connects clients with OAuth. Without it, as in some tests, only the static token works. */
  readonly oauth?: OAuthHandler;
  /** The client of a valid OAuth access token. */
  readonly clientOfAccessToken?: (token: string) => string | undefined;
  /** Serves approval pages at /approve/<token>. */
  readonly approvals?: ApprovalHandler;
  /** Serves sign-in pages at /sign-in/<token>. */
  readonly signIn?: SignInHandler;
  /** Serves the pages that add and change webhooks at /webhooks/<token>. */
  readonly webhooks?: SetupHandler;
  /** Serves the Disable links of the owner's alerts at /disable/<token>. */
  readonly disable?: DisableHandler;
  /** Gives the command on this machine a sign-in link, at /local/sign-in. */
  readonly localSignIn?: LocalSignInHandler;
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: Readonly<Record<string, string>>,
  headers: Readonly<Record<string, string>> = {},
): void {
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  response.end(JSON.stringify(body));
}

type RoutableRequest = IncomingMessage & { method: string; url: string };

/** Node.js types both as optional, because the same type also describes a client's response. */
function isRoutable(request: IncomingMessage): request is RoutableRequest {
  return request.method !== undefined && request.url !== undefined;
}

function pathOf(request: IncomingMessage): string {
  return (request.url ?? "").split("?", 1)[0] ?? "";
}

const MEDIA_PREFIX = "/media/";
const APPROVAL_PREFIX = "/approve/";
const SIGN_IN_PREFIX = "/sign-in/";
const WEBHOOK_PREFIX = "/webhooks/";
const DISABLE_PREFIX = "/disable/";

/** Names a route for the log. A path that is not known could contain anything, such as a token. */
function routeOf(path: string): string {
  if (path === "/mcp" || path === "/health" || path === LOCAL_SIGN_IN_PATH) {
    return path;
  }
  if (BRAND_FILES.has(path)) {
    return "/icon";
  }
  if (path.startsWith(MEDIA_PREFIX)) {
    return "/media";
  }
  if (isOAuthPath(path)) {
    return "/oauth";
  }
  if (path.startsWith(SIGN_IN_PREFIX)) {
    return "/sign-in";
  }
  if (path.startsWith(WEBHOOK_PREFIX)) {
    return "/webhooks";
  }
  if (path.startsWith(DISABLE_PREFIX)) {
    return "/disable";
  }
  return path.startsWith(APPROVAL_PREFIX) ? "/approve" : "unknown";
}

export function createHttpServer(options: HttpServerOptions): Server {
  const { handler, logger, publicUrl } = options;
  const authenticate = createAuthenticator(options.accessToken, options.clientOfAccessToken);
  // Tells a client where to sign in (RFC 9728). Without OAuth there is nowhere to send it.
  const challenge =
    options.oauth === undefined
      ? "Bearer"
      : `Bearer resource_metadata="${publicUrl.origin}${RESOURCE_METADATA_PATH}"`;
  const hostnames = [publicUrl.hostname, ...(options.allowLocal ? LOCAL_HOSTNAMES : [])];
  const hasValidHost = hostHeaderValidation(hostnames);
  const hasValidOrigin = originValidation(hostnames);
  const handleMcp = toNodeHandler(handler, {
    maxRequestBodySize: MAX_REQUEST_BYTES,
    onerror: () => logger.error("mcp.request_failed"),
  });

  const serveMcp = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (!hasValidHost(request, response) || !hasValidOrigin(request, response)) {
      return;
    }
    const client = authenticate(request.headers.authorization);
    if (client === undefined) {
      // Closing the connection avoids reading the body of an unauthorized request.
      sendJson(
        response,
        401,
        { error: "A valid access token is required." },
        { "www-authenticate": challenge, connection: "close" },
      );
      return;
    }
    if (!isRoutable(request)) {
      sendJson(response, 400, { error: "Invalid request." });
      return;
    }
    // The SDK hands this to the factory, which builds the tools that this client may use.
    const authenticated: RoutableRequest & { auth?: AuthInfo } = request;
    authenticated.auth = { ...client, scopes: [] };
    await handleMcp(authenticated, response);
  };

  /** The logo and icons, which change only with a release, so browsers may keep them a week. */
  const serveIcon = (path: string, request: IncomingMessage, response: ServerResponse): void => {
    const file = BRAND_FILES.get(path);
    if (file === undefined || (request.method !== "GET" && request.method !== "HEAD")) {
      sendJson(response, 405, { error: "Method not allowed." }, { allow: "GET, HEAD" });
      return;
    }
    response.writeHead(200, {
      "content-type": file.type,
      "content-length": String(file.body.length),
      "cache-control": "public, max-age=604800",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    });
    response.end(request.method === "HEAD" ? undefined : file.body);
  };

  const serveHealth = (request: IncomingMessage, response: ServerResponse): void => {
    if (request.method === "GET" || request.method === "HEAD") {
      sendJson(response, 200, { status: "ok" });
    } else {
      sendJson(response, 405, { error: "Method not allowed." }, { allow: "GET, HEAD" });
    }
  };

  const server = createServer({ requestTimeout: REQUEST_TIMEOUT_MS }, (request, response) => {
    const startedAt = performance.now();
    const requestId = randomUUID();
    const path = pathOf(request);
    const route = routeOf(path);
    response.setHeader("x-request-id", requestId);
    const fail = () => {
      logger.error("http.request_failed", { requestId, route });
      if (response.headersSent) {
        response.destroy();
      } else {
        sendJson(response, 500, { error: "The request could not be completed." });
      }
    };
    response.once("close", () => {
      logger.info("http.request", {
        requestId,
        route,
        status: response.statusCode,
        durationMs: Math.round(performance.now() - startedAt),
      });
    });

    if (path === "/health") {
      serveHealth(request, response);
    } else if (route === "/icon") {
      if (hasValidHost(request, response)) {
        serveIcon(path, request, response);
      }
    } else if (path === "/mcp") {
      serveMcp(request, response).catch(fail);
    } else if (path === LOCAL_SIGN_IN_PATH && options.localSignIn !== undefined) {
      // Called by the command in the container with 127.0.0.1 as the host; the handler accepts
      // only a direct call from this machine, with the access token.
      options.localSignIn(request, response).catch(fail);
    } else if (route === "/approve" && options.approvals !== undefined) {
      // A form from another site could otherwise try PINs in the owner's browser.
      if (hasValidHost(request, response) && hasValidOrigin(request, response)) {
        options.approvals(path.slice(APPROVAL_PREFIX.length), request, response).catch(fail);
      }
    } else if (route === "/webhooks" && options.webhooks !== undefined) {
      // Like approvals: the form takes a PIN, so it must come from this page.
      if (hasValidHost(request, response) && hasValidOrigin(request, response)) {
        options.webhooks(path.slice(WEBHOOK_PREFIX.length), request, response).catch(fail);
      }
    } else if (route === "/disable" && options.disable !== undefined) {
      // The button posts a form, which must come from this page.
      if (hasValidHost(request, response) && hasValidOrigin(request, response)) {
        options.disable(path.slice(DISABLE_PREFIX.length), request, response).catch(fail);
      }
    } else if (route === "/oauth" && options.oauth !== undefined) {
      // Clients call the other endpoints from their own servers and pages. Only the form with
      // the PIN must come from this server's own page.
      const isForm = path === "/oauth/authorize" && request.method === "POST";
      if (hasValidHost(request, response) && (!isForm || hasValidOrigin(request, response))) {
        options.oauth(path, request, response).catch(fail);
      }
    } else if (route === "/sign-in" && options.signIn !== undefined) {
      if (hasValidHost(request, response)) {
        options.signIn(path.slice(SIGN_IN_PREFIX.length), request, response).catch(fail);
      }
    } else if (route === "/media" && options.media !== undefined) {
      if (hasValidHost(request, response)) {
        options.media(path.slice(MEDIA_PREFIX.length), request, response).catch(fail);
      }
    } else {
      sendJson(response, 404, { error: "Not found." });
    }
  });
  return server;
}
