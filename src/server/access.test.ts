import { describe, expect, it } from "vitest";
import { createAuthorizationCheck } from "./access.js";

const TOKEN = "correct-token-".padEnd(64, "x");

describe("createAuthorizationCheck", () => {
  const isAuthorized = createAuthorizationCheck(TOKEN);

  it.each([`Bearer ${TOKEN}`, `bearer ${TOKEN}`])("accepts the token", (header) => {
    expect(isAuthorized(header)).toBe(true);
  });

  it("accepts a token with every character that a bearer token may have", () => {
    const token = "Zm9v.YmFy_~+/-".padEnd(48, "x").concat("==");

    expect(createAuthorizationCheck(token)(`Bearer ${token}`)).toBe(true);
    expect(createAuthorizationCheck(token)(`Bearer ${token.slice(0, -2)}`)).toBe(false);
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
});
