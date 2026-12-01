import type { IncomingMessage, ServerResponse } from "node:http";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { AccountManager } from "../accounts/account-manager.js";
import { AccountError, NotFoundError } from "../accounts/errors.js";
import type { MediaFile } from "../accounts/whatsapp-port.js";
import type { Logger } from "../logging/logger.js";
import { type MediaLinks, TOKEN_PATTERN } from "./media-links.js";
import { mediaHeaders } from "./media-response.js";

/** A download stops when no chunk arrives for this long, so that it never hangs. */
export const IDLE_TIMEOUT_MS = 60_000;

export type MediaHandler = (
  token: string,
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<void>;

function sendError(response: ServerResponse, status: number, message: string): void {
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify({ error: message }));
}

/** Destroys the stream when it delivers nothing for the given time. */
function stopWhenIdle(stream: Readable, idleMs: number): void {
  let timer = setTimeout(() => stream.destroy(new Error("idle")), idleMs);
  stream.on("data", () => {
    clearTimeout(timer);
    timer = setTimeout(() => stream.destroy(new Error("idle")), idleMs);
  });
  stream.once("close", () => clearTimeout(timer));
}

/**
 * Serves the file behind a download link. The link is the only credential, so it works in any
 * browser, and it names one file of one account for a short time.
 */
export function createMediaHandler(
  links: MediaLinks,
  manager: AccountManager,
  logger: Logger,
  idleMs = IDLE_TIMEOUT_MS,
): MediaHandler {
  return async (token, request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.setHeader("allow", "GET, HEAD");
      sendError(response, 405, "Method not allowed.");
      return;
    }
    const target = TOKEN_PATTERN.test(token) ? links.resolve(token) : undefined;
    if (target === undefined) {
      sendError(response, 404, "This link is unknown or has expired. Ask for the file again.");
      return;
    }
    let file: MediaFile;
    try {
      file = await manager.port(target.accountId).openMedia(target.messageId);
    } catch (error) {
      if (error instanceof NotFoundError) {
        sendError(response, 404, error.message);
      } else if (error instanceof AccountError) {
        sendError(response, 409, error.message);
      } else {
        logger.error("media.open_failed");
        sendError(response, 502, "WhatsApp did not deliver the file. Try again.");
      }
      return;
    }
    response.writeHead(200, mediaHeaders(file.mimeType, file.fileName));
    if (request.method === "HEAD") {
      file.stream.destroy();
      response.end();
      return;
    }
    stopWhenIdle(file.stream, idleMs);
    try {
      await pipeline(file.stream, response);
    } catch {
      // The browser left, or WhatsApp stopped sending. Neither can be answered any more.
      logger.error("media.stream_failed");
      response.destroy();
    }
  };
}
