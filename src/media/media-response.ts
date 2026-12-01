/**
 * Types that a browser shows without running anything. Every other type, such as HTML, SVG or
 * JavaScript, is sent as a plain download, because the sender chose it.
 */
const SAFE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "audio/ogg",
  "audio/mpeg",
  "audio/mp4",
  "audio/aac",
  "audio/amr",
  "video/mp4",
  "video/3gpp",
  "application/pdf",
]);

/** Returns the bare type when it is safe, and `application/octet-stream` otherwise. */
export function safeContentType(mimeType: string): string {
  const bare = mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return SAFE_TYPES.has(bare) ? bare : "application/octet-stream";
}

/** Keeps a file name that a sender chose from reaching a header or a path. */
export function safeFileName(fileName: string | null): string {
  const cleaned = (fileName ?? "")
    .normalize("NFC")
    // Control and format characters, such as a reversed text direction, and path separators.
    .replace(/[\p{Cc}\p{Cf}/\\]/gu, "")
    .replace(/^[.\s]+/, "")
    .trim()
    .slice(0, 120);
  return cleaned === "" ? "whatsapp-file" : cleaned;
}

/**
 * Headers that make every browser download the file instead of opening it. There is no length,
 * because the size that WhatsApp reports can differ from the bytes it delivers.
 */
export function mediaHeaders(mimeType: string, fileName: string | null): Record<string, string> {
  const name = safeFileName(fileName);
  const ascii = name.replace(/[^\x20-\x7E]/g, "_").replace(/["%]/g, "_");
  return {
    "content-type": safeContentType(mimeType),
    "content-disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  };
}
