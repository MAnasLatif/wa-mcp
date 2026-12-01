import { describe, expect, it } from "vitest";
import { BAR_LOGO, ICON_LINKS } from "../server/brand.js";
import {
  formatPairingCode,
  REFRESH_SECONDS,
  signInPage,
  unknownSignInPage,
} from "./sign-in-page.js";

const EXPIRES = new Date("2026-12-01T10:10:00Z");
const REFRESH = `<meta http-equiv="refresh" content="${REFRESH_SECONDS}">`;

/** Nothing that runs, and nothing loaded from elsewhere: only the server's own icons. */
function expectSelfContained(html: string): void {
  expect(html).toContain(ICON_LINKS);
  expect(html.replace(ICON_LINKS, "").replace(BAR_LOGO, "")).not.toMatch(
    /<script|<iframe|<img|<link|src=|https?:\/\//i,
  );
  expect(html).toContain('<html lang="en">');
}

describe("sign-in page", () => {
  it("says when the code was scanned, and keeps updating until the sign-in is complete", async () => {
    const scanned = await signInPage("Work", { kind: "pending", scanned: true }, EXPIRES);
    const done = await signInPage("Work", { kind: "connected" }, EXPIRES);

    expect(scanned).toContain("Scan complete.");
    expect(scanned).toContain(REFRESH);
    expect(done).toContain("Sign-in complete.");
  });

  it("says how many minutes the link still works", async () => {
    const html = await signInPage(
      "Work",
      { kind: "pending" },
      EXPIRES,
      EXPIRES.getTime() - 4 * 60_000 - 1,
    );

    expect(html).toContain('<time datetime="2026-12-01T10:10:00.000Z">5 more minutes</time>');
  });

  it("shows the QR code with a text alternative, and updates itself", async () => {
    const html = await signInPage("Work", { kind: "code", code: "2@abc,def", ageMs: 0 }, EXPIRES);

    expectSelfContained(html.replace(/<svg[\s\S]*<\/svg>/, ""));
    expect(html).toContain("<svg");
    expect(html).toContain('role="img" aria-label="QR code to link WhatsApp.');
    expect(html).toContain(REFRESH);
    expect(html).toContain("2026-12-01T10:10:00.000Z");
    expect(html).not.toContain("2@abc,def");
  });

  it("shows a pairing code instead of the QR code once there is one", async () => {
    const html = await signInPage(
      "Work",
      { kind: "code", code: "2@abc", ageMs: 0, pairingCode: "ABCD1234" },
      EXPIRES,
    );

    expectSelfContained(html);
    expect(html).toContain(">ABCD-1234<");
    expect(html).toContain('aria-label="Pairing code A B C D - 1 2 3 4"');
    expect(html).toContain("Link with phone number instead");
    expect(html).not.toContain('class="qr"');
  });

  it("says when it is waiting, done or stopped, and stops updating when done", async () => {
    const pending = await signInPage("Work", { kind: "pending" }, EXPIRES);
    const done = await signInPage("Work", { kind: "connected" }, EXPIRES);
    const expired = await signInPage(
      "Work",
      { kind: "disconnected", problem: "sign_in_expired" },
      EXPIRES,
    );
    const stopped = await signInPage("Work", { kind: "disconnected" }, EXPIRES);

    for (const html of [pending, done, expired, stopped]) {
      expectSelfContained(html);
    }
    expect(pending).toContain("starting");
    expect(pending).toContain(REFRESH);
    expect(done).toContain("Signed in.");
    expect(done).not.toContain("http-equiv");
    expect(expired).toContain('role="alert">Nobody scanned the code in time.');
    expect(stopped).toContain("not connecting");
  });

  it("escapes the account name", async () => {
    const html = await signInPage('<b>"Me"</b>', { kind: "connected" }, EXPIRES);

    expect(html).toContain("&lt;b&gt;&quot;Me&quot;&lt;/b&gt;");
    expect(html).not.toContain("<b>");
  });

  it("explains an unknown link, and formats only codes of eight characters", () => {
    expect(unknownSignInPage()).toContain("no longer works");
    expect(formatPairingCode("ABCD1234")).toBe("ABCD-1234");
    expect(formatPairingCode("ABC")).toBe("ABC");
  });
});
