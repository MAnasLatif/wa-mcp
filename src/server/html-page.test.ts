import { describe, expect, it } from "vitest";
import { avatar, PAGE_HEADERS, page, SHARED_STYLE } from "./html-page.js";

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

  // Pages load on phones with little data, so the shared look stays small (#100).
  it("keeps the shared style under 4 KB, with nothing loaded from elsewhere", () => {
    expect(Buffer.byteLength(SHARED_STYLE)).toBeLessThan(4096);
    expect(SHARED_STYLE).not.toMatch(/url\(|@import|https?:/);
  });
});

describe("page shell", () => {
  it("wraps the body in the shared bar, card and footer, without script", () => {
    const html = page("A <title>", "<p>Body</p>");

    expect(html).toContain("<title>A &lt;title&gt;</title>");
    expect(html).toContain('<header class="bar">');
    expect(html).toContain("<main><p>Body</p></main>");
    expect(html).not.toMatch(/<script|<img|<link/);
  });

  it("shows the first letter of a name as an avatar, and # for anything else", () => {
    expect(avatar(" ali")).toContain(">A<");
    expect(avatar("😀 Smile")).toContain(">#<");
    expect(avatar("")).toContain(">#<");
    expect(avatar("<b>")).toContain(">#<");
  });
});
