import { describe, expect, it } from "vitest";
import { createAuthorizationCheck } from "./access.js";

const TOKEN = "correct-token-".padEnd(64, "x");

describe("createAuthorizationCheck", () => {
  const isAuthorized = createAuthorizationCheck(TOKEN);

  it.each([`Bearer ${TOKEN}`, `bearer ${TOKEN}`])("accepts the token", (header) => {
    expect(isAuthorized(header)).toBe(true);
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
