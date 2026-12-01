import { createHmac } from "node:crypto";

/**
 * The key of a secret. A secret in the format of Standard Webhooks, "whsec_" and base64, is
 * decoded as that standard says; any other secret is used as its UTF-8 bytes, so that the
 * owner can use what their receiver already has.
 */
function keyOf(secret: string): Buffer {
  return secret.startsWith("whsec_")
    ? Buffer.from(secret.slice("whsec_".length), "base64")
    : Buffer.from(secret, "utf8");
}

/**
 * Signs a delivery as Standard Webhooks describes (https://www.standardwebhooks.com), so that a
 * receiver can check it with any of its libraries: an HMAC-SHA256 over the ID, the time in
 * seconds and the body, joined by dots.
 */
export function sign(secret: string, id: string, timestampSeconds: number, body: string): string {
  const signature = createHmac("sha256", keyOf(secret))
    .update(`${id}.${timestampSeconds}.${body}`)
    .digest("base64");
  return `v1,${signature}`;
}

/**
 * The headers of one try of a delivery. The ID stays the same for every try, so that the
 * receiver can handle a delivery once; the signature comes only with the owner's secret.
 */
export function deliveryHeaders(
  secret: string | null,
  id: string,
  timestampSeconds: number,
  body: string,
): Record<string, string> {
  return {
    "webhook-id": id,
    "webhook-timestamp": String(timestampSeconds),
    ...(secret === null ? {} : { "webhook-signature": sign(secret, id, timestampSeconds, body) }),
  };
}
