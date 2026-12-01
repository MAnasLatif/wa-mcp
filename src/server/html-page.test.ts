import { describe, expect, it } from "vitest";
import { PAGE_HEADERS } from "./html-page.js";

describe("headers of the server's own pages", () => {
  // Checked in Chromium: "no-referrer" sends "Origin: null" with a form post, which the server
  // refuses, and the others here give a page's address, which holds a token, to other sites.
  it("keeps the address from other sites, and lets forms name their origin", () => {
    expect(PAGE_HEADERS["referrer-policy"]).toBe("same-origin");
  });

  it("allows no script, no outside resource and no framing", () => {
    const policy = PAGE_HEADERS["content-security-policy"];

    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain("script-src");
  });
});
