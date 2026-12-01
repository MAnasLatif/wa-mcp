import { describe, expect, it } from "vitest";
import { MAX_HEADERS, parseHeaderLines, validSecret } from "./headers.js";

describe("parseHeaderLines", () => {
  it("reads one header per line and skips empty lines", () => {
    expect(parseHeaderLines("Authorization: Bearer abc:def\r\n\n  X-Api-Key :  123  ")).toEqual([
      ["Authorization", "Bearer abc:def"],
      ["X-Api-Key", "123"],
    ]);
    expect(parseHeaderLines("")).toEqual([]);
  });

  it.each([
    ["no colon", "Authorization Bearer abc", "Name: value"],
    ["an empty value", "Authorization:", "Name: value"],
    ["a name with a space", "Auth key: abc", "Name: value"],
    ["a header the server sets", "Content-Type: text/plain", "sets the header Content-Type"],
    ["a signature header", "webhook-signature: v1,abc", "sets the header"],
    ["a repeated header", "X-A: 1\nx-a: 2", "appears twice"],
    ["a control character", "X-A: a\u0007b", "invalid characters"],
    ["a long value", `X-A: ${"a".repeat(2_049)}`, "too long"],
  ])("refuses %s", (_name, text, problem) => {
    expect(() => parseHeaderLines(text)).toThrow(problem);
  });

  it("refuses too many headers", () => {
    const lines = Array.from({ length: MAX_HEADERS + 1 }, (_, index) => `X-${index}: v`);

    expect(() => parseHeaderLines(lines.join("\n"))).toThrow(`at most ${MAX_HEADERS}`);
  });
});

describe("validSecret", () => {
  it("accepts a secret of 16 to 256 characters, without surrounding spaces", () => {
    expect(validSecret("  my own signing secret ")).toBe("my own signing secret");
  });

  it.each(["short", "x".repeat(257)])("refuses %s", (secret) => {
    expect(() => validSecret(secret)).toThrow("16 to 256 characters");
  });
});
