import { describe, expect, it } from "vitest";
import { SIGN_IN_LINK_LIFETIME_MS, SIGN_IN_TOKEN_PATTERN, SignInLinks } from "./sign-in-links.js";

describe("SignInLinks", () => {
  it("gives an account one unguessable link until it expires", () => {
    let now = 1_000;
    const links = new SignInLinks(() => now);

    const first = links.linkFor("acc_1");
    expect(first.token).toMatch(SIGN_IN_TOKEN_PATTERN);
    expect(first.expiresAt.getTime()).toBe(1_000 + SIGN_IN_LINK_LIFETIME_MS);
    expect(links.linkFor("acc_1").token).toBe(first.token);
    expect(links.linkFor("acc_2").token).not.toBe(first.token);
    expect(links.resolve(first.token)).toEqual({ accountId: "acc_1", expiresAt: first.expiresAt });

    now += SIGN_IN_LINK_LIFETIME_MS;
    expect(links.resolve(first.token)).toBeUndefined();
    expect(links.linkFor("acc_1").token).not.toBe(first.token);
  });

  it("stops a link after the sign-in, and forgets unknown tokens", () => {
    const links = new SignInLinks();
    const { token } = links.linkFor("acc_1");

    links.revoke(token);

    expect(links.resolve(token)).toBeUndefined();
    expect(links.resolve("x".repeat(43))).toBeUndefined();
  });

  it("keeps at most one hundred links, dropping the oldest", () => {
    const links = new SignInLinks();
    const { token: oldest } = links.linkFor("acc_0");
    for (let index = 1; index <= 100; index += 1) {
      links.linkFor(`acc_${index}`);
    }

    expect(links.size).toBe(100);
    expect(links.resolve(oldest)).toBeUndefined();
  });
});
