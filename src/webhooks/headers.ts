import type { WebhookHeader } from "./webhook-store.js";

/** At most this many headers for each webhook. */
export const MAX_HEADERS = 10;

const MAX_VALUE_LENGTH = 2_048;

/** A header name as HTTP allows it. */
const NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/;

/**
 * Headers that the server sets itself, or that would change how the request travels. The
 * owner's headers may not replace them.
 */
const RESERVED = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "content-type",
  "expect",
  "host",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "webhook-id",
  "webhook-signature",
  "webhook-timestamp",
]);

/** A problem with what the owner typed, written for the owner. */
export class HeaderProblem extends Error {
  override readonly name = "HeaderProblem";
}

/**
 * Reads headers that the owner typed, one per line as "Name: value", such as
 * "Authorization: Bearer abc". Empty lines are skipped.
 *
 * @throws {HeaderProblem} for a line that is not a header, a name the server sets itself, or
 *   too many headers
 */
export function parseHeaderLines(text: string): WebhookHeader[] {
  const headers: WebhookHeader[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") {
      continue;
    }
    const colon = line.indexOf(":");
    const name = colon < 0 ? "" : line.slice(0, colon).trim();
    const value = colon < 0 ? "" : line.slice(colon + 1).trim();
    if (!NAME.test(name) || value === "") {
      throw new HeaderProblem(
        "Write each header on its own line as Name: value, for example Authorization: Bearer abc123.",
      );
    }
    const lower = name.toLowerCase();
    if (RESERVED.has(lower)) {
      throw new HeaderProblem(`The server sets the header ${name} itself. Remove it.`);
    }
    if (seen.has(lower)) {
      throw new HeaderProblem(`The header ${name} appears twice. Keep one.`);
    }
    if (value.length > MAX_VALUE_LENGTH || [...value].some((char) => char.charCodeAt(0) < 32)) {
      throw new HeaderProblem(`The value of ${name} is too long or has invalid characters.`);
    }
    seen.add(lower);
    headers.push([name, value]);
  }
  if (headers.length > MAX_HEADERS) {
    throw new HeaderProblem(`Use at most ${MAX_HEADERS} headers.`);
  }
  return headers;
}

/** The shortest secret that is accepted, so that a signature is worth checking. */
export const MIN_SECRET_LENGTH = 16;

/**
 * Checks a signing secret that the owner gave.
 *
 * @throws {HeaderProblem} for a secret that is too short or too long
 */
export function validSecret(value: string): string {
  const secret = value.trim();
  if (secret.length < MIN_SECRET_LENGTH || secret.length > 256) {
    throw new HeaderProblem(
      `The signing secret must have ${MIN_SECRET_LENGTH} to 256 characters, or leave it empty.`,
    );
  }
  return secret;
}
