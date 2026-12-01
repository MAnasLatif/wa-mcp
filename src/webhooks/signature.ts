import { createHmac } from "node:crypto";

/**
 * Signs a delivery as Standard Webhooks describes (https://www.standardwebhooks.com), so that a
 * receiver can check it with any of its libraries: an HMAC-SHA256, keyed with the bytes of the
 * secret after "whsec_", over the ID, the time in seconds and the body, joined by dots.
 */
export function sign(secret: string, id: string, timestampSeconds: number, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const signature = createHmac("sha256", key)
    .update(`${id}.${timestampSeconds}.${body}`)
    .digest("base64");
  return `v1,${signature}`;
}

/** The headers of one try of a delivery. The ID stays the same for every try. */
export function signedHeaders(
  secret: string,
  id: string,
  timestampSeconds: number,
  body: string,
): Record<string, string> {
  return {
    "webhook-id": id,
    "webhook-timestamp": String(timestampSeconds),
    "webhook-signature": sign(secret, id, timestampSeconds, body),
  };
}
