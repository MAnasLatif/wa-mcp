import { describe, expect, it } from "vitest";
import { mediaHeaders, safeContentType, safeFileName } from "./media-response.js";

describe("media responses", () => {
  it.each([
    ["image/jpeg", "image/jpeg"],
    ["audio/ogg; codecs=opus", "audio/ogg"],
    ["APPLICATION/PDF", "application/pdf"],
    ["text/html", "application/octet-stream"],
    ["image/svg+xml", "application/octet-stream"],
    ["application/javascript", "application/octet-stream"],
    ["", "application/octet-stream"],
  ])("serves %j as %s", (declared, served) => {
    expect(safeContentType(declared)).toBe(served);
  });

  it.each([
    ["report.pdf", "report.pdf"],
    ["../../etc/passwd", "etcpasswd"],
    ["..\\secret.exe", "secret.exe"],
    ["invoice‮fdp.exe", "invoicefdp.exe"],
    ['a"b\r\nSet-Cookie: x', 'a"bSet-Cookie: x'],
    ["...", "whatsapp-file"],
    [null, "whatsapp-file"],
  ])("cleans the file name %j", (name, cleaned) => {
    expect(safeFileName(name)).toBe(cleaned);
  });

  it("limits a long file name", () => {
    expect(safeFileName("a".repeat(500))).toHaveLength(120);
  });

  it("always downloads, with a name that cannot break the header", () => {
    const headers = mediaHeaders("text/html", 'Rechnung "März"%.html');

    expect(headers).toMatchObject({
      "content-type": "application/octet-stream",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "no-store",
    });
    expect(headers["content-disposition"]).toBe(
      `attachment; filename="Rechnung _M_rz__.html"; filename*=UTF-8''Rechnung%20%22M%C3%A4rz%22%25.html`,
    );
    expect(headers).not.toHaveProperty("content-length");
  });
});
