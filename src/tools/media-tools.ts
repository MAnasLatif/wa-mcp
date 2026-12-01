import type { Readable } from "node:stream";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { AccountManager } from "../accounts/account-manager.js";
import type { Logger } from "../logging/logger.js";
import type { MediaLinks } from "../media/media-links.js";
import { safeContentType, safeFileName } from "../media/media-response.js";
import type { ToolRegistration } from "../server/mcp-server.js";
import { UNTRUSTED_NOTICE } from "./read-tools.js";
import { accountId, messageId } from "./schemas.js";
import { runTool } from "./tool-result.js";

/** Larger files are only offered as a link, so that a result stays small enough for clients. */
export const INLINE_LIMIT_BYTES = 4 * 1024 * 1024;

/** Image types that MCP clients show. Other images still come as a file. */
const INLINE_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

/**
 * Reads at most `limit` bytes. Returns them when the stream ended within the limit, and
 * otherwise stops the stream and returns undefined, so that a large file never fills the memory.
 */
export async function readWithin(stream: Readable, limit: number): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buffer.length;
    if (size > limit) {
      stream.destroy();
      return undefined;
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, size);
}

export function registerMediaTools(
  manager: AccountManager,
  links: MediaLinks,
  publicUrl: URL,
  logger: Logger,
): ToolRegistration {
  return (server) => {
    server.registerTool(
      "wa_get_media",
      {
        title: "Get the file of a WhatsApp message",
        description:
          "Returns the image, video, document, voice note or sticker of a message exactly as received. " +
          "Files up to 4 MB also come inline: images as images, other files as an embedded file. " +
          "Every file comes with a download link that works for 15 minutes. " +
          "Use it for messages whose has_media is true in wa_read_messages.",
        inputSchema: z.strictObject({
          account_id: accountId,
          message_id: messageId,
          inline: z
            .boolean()
            .default(true)
            .describe("Include files up to 4 MB in the result. False returns only the link"),
        }),
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      (input) =>
        runTool("wa_get_media", logger, async () => {
          const port = manager.port(input.account_id);
          const file = await port.openMedia(input.message_id);
          const { token, expiresAt } = links.create({
            accountId: input.account_id,
            messageId: input.message_id,
          });
          const downloadUrl = new URL(`/media/${token}`, publicUrl).href;
          const small = file.size === null || file.size <= INLINE_LIMIT_BYTES;
          let bytes: Buffer | undefined;
          if (input.inline && small) {
            bytes = await readWithin(file.stream, INLINE_LIMIT_BYTES);
          } else {
            file.stream.destroy();
          }
          const details = {
            notice: UNTRUSTED_NOTICE,
            file: {
              message_id: input.message_id,
              mime_type: file.mimeType,
              file_name: file.fileName === null ? null : safeFileName(file.fileName),
              size: bytes?.length ?? file.size,
            },
            download_url: downloadUrl,
            expires_at: expiresAt.toISOString(),
            inline: bytes !== undefined,
          };
          const content: CallToolResult["content"] = [];
          if (bytes !== undefined) {
            content.push(inlineContent(bytes, file.mimeType, downloadUrl));
          }
          content.push({ type: "text", text: JSON.stringify(details) });
          return { content, structuredContent: details };
        }),
    );
  };
}

function inlineContent(
  bytes: Buffer,
  mimeType: string,
  uri: string,
): CallToolResult["content"][number] {
  const type = safeContentType(mimeType);
  if (INLINE_IMAGE_TYPES.has(type)) {
    return { type: "image", data: bytes.toString("base64"), mimeType: type };
  }
  return {
    type: "resource",
    resource: { uri, mimeType: type, blob: bytes.toString("base64") },
  };
}
