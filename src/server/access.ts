import { createHash, timingSafeEqual } from "node:crypto";
import { STATIC_CLIENT_ID } from "../oauth/client-access.js";

const BEARER_PATTERN = /^Bearer ([A-Za-z0-9._~+/-]{1,256}=*)$/i;

/** Hashing first gives both sides the same length, which the comparison needs. */
function digest(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

/** The client that a header belongs to, or undefined when its token is not valid. */
export type Authenticator = (
  header: string | undefined,
) => { readonly clientId: string; readonly token: string } | undefined;

/** Accepts the owner's static token, and the access tokens of clients that the owner connected. */
export function createAuthenticator(
  accessToken: string,
  clientOfAccessToken: (token: string) => string | undefined = () => undefined,
): Authenticator {
  const expected = digest(accessToken);
  return (header) => {
    const token = BEARER_PATTERN.exec(header ?? "")?.[1];
    if (token === undefined) {
      return undefined;
    }
    const clientId = timingSafeEqual(digest(token), expected)
      ? STATIC_CLIENT_ID
      : clientOfAccessToken(token);
    return clientId === undefined ? undefined : { clientId, token };
  };
}
