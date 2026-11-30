import { createHash, timingSafeEqual } from "node:crypto";

const BEARER_PATTERN = /^Bearer ([A-Za-z0-9._~+/-]{1,256}=*)$/i;

/** Hashing first gives both sides the same length, which the comparison needs. */
function digest(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

export type AuthorizationCheck = (header: string | undefined) => boolean;

export function createAuthorizationCheck(accessToken: string): AuthorizationCheck {
  const expected = digest(accessToken);
  return (header) => {
    const token = BEARER_PATTERN.exec(header ?? "")?.[1];
    return token !== undefined && timingSafeEqual(digest(token), expected);
  };
}
