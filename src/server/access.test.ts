import { describe, expect, it } from "vitest";
import { STATIC_CLIENT_ID } from "../oauth/client-access.js";
import { createAuthenticator } from "./access.js";

const TOKEN = "correct-token-".padEnd(64, "x");

describe("createAuthenticator", () => {
  const authenticate = createAuthenticator(TOKEN);
  const isAuthorized = (header: string | undefined) => authenticate(header) !== undefined;

  it.each([`Bearer ${TOKEN}`, `bearer ${TOKEN}`])("accepts the token", (header) => {
    expect(isAuthorized(header)).toBe(true);
  });

  it("accepts a token with every character that a bearer token may have", () => {
    const token = "Zm9v.YmFy_~+/-".padEnd(48, "x").concat("==");

    expect(createAuthenticator(token)(`Bearer ${token}`)?.clientId).toBe(STATIC_CLIENT_ID);
    expect(createAuthenticator(token)(`Bearer ${token.slice(0, -2)}`)).toBeUndefined();
  });

  it.each([
    undefined,
    "",
    "Bearer",
    "Bearer ",
    TOKEN,
    `Basic ${TOKEN}`,
    `Bearer  ${TOKEN}`,
    `Bearer ${TOKEN} `,
    `Bearer ${TOKEN}x`,
    `Bearer ${TOKEN.slice(0, -1)}`,
    `Bearer ${TOKEN.toUpperCase()}`,
    `Bearer ${TOKEN}, Bearer ${TOKEN}`,
    `Bearer ${"a".repeat(10_000)}`,
  ])("rejects %j", (header) => {
    expect(isAuthorized(header)).toBe(false);
  });

  it("names the client of an OAuth token, and the owner's token never belongs to one", () => {
    const both = createAuthenticator(TOKEN, (token) => (token === "good" ? "client_1" : undefined));

    expect(both("Bearer good")?.clientId).toBe("client_1");
    expect(both("Bearer bad")).toBeUndefined();
    expect(both(`Bearer ${TOKEN}`)?.clientId).toBe(STATIC_CLIENT_ID);
  });
});
