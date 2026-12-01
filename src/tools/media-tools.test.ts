import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionEvents } from "../accounts/session.js";
import type { MediaFile, WhatsAppPort } from "../accounts/whatsapp-port.js";
import { createLogger } from "../logging/logger.js";
import { MediaLinks } from "../media/media-links.js";
import { createMediaHandler } from "../media/media-route.js";
import { type RunningServer, start } from "../startup.js";
import { FakePort, fakeSessionFactory } from "../testing/fake-whatsapp.js";
import { INLINE_LIMIT_BYTES, readWithin } from "./media-tools.js";

const TOKEN = "test-token-".padEnd(64, "x");
const IMAGE_ID = "false_1@c.us_IMAGE";
const PDF_ID = "false_1@c.us_PDF";
const BIG_ID = "false_1@c.us_BIG";

interface Reply {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: Buffer;
}

function download(url: string, port: number, options: { method?: string; host?: string } = {}) {
  const { pathname } = new URL(url);
  return new Promise<Reply>((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method: options.method ?? "GET",
        headers: { host: options.host ?? "localhost" },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    outgoing.on("error", reject);
    outgoing.end();
  });
}

describe("media tools", () => {
  let server: RunningServer;
  let client: Client;
  let dataDirectory: string;
  let ports: Map<string, WhatsAppPort>;
  let events: SessionEvents[];
  let logs: string;
  const image = randomBytes(5_000);
  const pdf = randomBytes(3_000);

  beforeEach(async () => {
    dataDirectory = await mkdtemp(join(tmpdir(), "wa-mcp-media-"));
    ports = new Map();
    events = [];
    logs = "";
    server = await start(
      { NODE_ENV: "development", PUBLIC_URL: "http://localhost", MCP_ACCESS_TOKEN: TOKEN },
      createLogger({
        write: (line: string) => {
          logs += line;
          return true;
        },
      }),
      {
        port: 0,
        host: "127.0.0.1",
        dataDirectory,
        createSession: fakeSessionFactory(ports, events),
      },
    );
    client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
      }),
    );
  });

  afterEach(async () => {
    await client.close();
    await server.stop();
    await rm(dataDirectory, { recursive: true, force: true });
  });

  async function connected(): Promise<{ id: string; port: FakePort }> {
    const added = await client.callTool({
      name: "wa_add_account",
      arguments: { name: "Personal" },
    });
    const id = String((added.structuredContent as { id: string }).id);
    const port = new FakePort();
    port.files.set(IMAGE_ID, { mimeType: "image/jpeg", fileName: null, bytes: image });
    port.files.set(PDF_ID, { mimeType: "application/pdf", fileName: "../Invoice.pdf", bytes: pdf });
    port.files.set(BIG_ID, {
      mimeType: "video/mp4",
      fileName: "clip.mp4",
      bytes: Buffer.alloc(INLINE_LIMIT_BYTES + 1, 7),
    });
    ports.set(id, port);
    await client.callTool({ name: "wa_connect_account", arguments: { account_id: id } });
    events.at(-1)?.onReady();
    return { id, port };
  }

  async function getMedia(args: Record<string, unknown>) {
    const result = await client.callTool({ name: "wa_get_media", arguments: args });
    return {
      isError: result.isError === true,
      content: result.content as Array<Record<string, unknown>>,
      data: result.structuredContent as {
        download_url: string;
        inline: boolean;
        file: { mime_type: string; file_name: string | null; size: number | null };
      },
    };
  }

  it("returns an image inline, unchanged, with a link", async () => {
    const { id } = await connected();

    const { content, data } = await getMedia({ account_id: id, message_id: IMAGE_ID });

    expect(content[0]).toEqual({
      type: "image",
      mimeType: "image/jpeg",
      data: image.toString("base64"),
    });
    expect(data).toMatchObject({ inline: true, file: { mime_type: "image/jpeg", size: 5_000 } });
    expect(data.download_url).toMatch(/^http:\/\/localhost\/media\/[\w-]{43}$/);
  });

  it("returns another file as an embedded file, with a clean name", async () => {
    const { id } = await connected();

    const { content, data } = await getMedia({ account_id: id, message_id: PDF_ID });

    expect(content[0]).toEqual({
      type: "resource",
      resource: {
        uri: data.download_url,
        mimeType: "application/pdf",
        blob: pdf.toString("base64"),
      },
    });
    expect(data.file.file_name).toBe("Invoice.pdf");
  });

  it("offers a large file only as a link, without reading it", async () => {
    const { id } = await connected();

    const { content, data } = await getMedia({ account_id: id, message_id: BIG_ID });

    expect(content).toHaveLength(1);
    expect(data).toMatchObject({ inline: false, file: { size: INLINE_LIMIT_BYTES + 1 } });
  });

  it("returns only the link when asked", async () => {
    const { id } = await connected();

    const { content, data } = await getMedia({
      account_id: id,
      message_id: IMAGE_ID,
      inline: false,
    });

    expect(content).toHaveLength(1);
    expect(data.inline).toBe(false);
  });

  it("downloads exactly the bytes that WhatsApp delivered, as an attachment", async () => {
    const { id } = await connected();
    const { data } = await getMedia({ account_id: id, message_id: PDF_ID, inline: false });

    const reply = await download(data.download_url, server.port);

    expect(reply.status).toBe(200);
    expect(reply.body.equals(pdf)).toBe(true);
    expect(reply.headers["content-type"]).toBe("application/pdf");
    expect(reply.headers["content-disposition"]).toContain('attachment; filename="Invoice.pdf"');
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("streams a large file in chunks", async () => {
    const { id } = await connected();
    const { data } = await getMedia({ account_id: id, message_id: BIG_ID });

    const reply = await download(data.download_url, server.port);

    expect(reply.body.length).toBe(INLINE_LIMIT_BYTES + 1);
  });

  it("answers HEAD without sending the file", async () => {
    const { id } = await connected();
    const { data } = await getMedia({ account_id: id, message_id: IMAGE_ID, inline: false });

    const reply = await download(data.download_url, server.port, { method: "HEAD" });

    expect(reply).toMatchObject({ status: 200, body: Buffer.alloc(0) });
  });

  it("refuses an unknown link, another method and another host, and never logs a token", async () => {
    const { id } = await connected();
    const { data } = await getMedia({ account_id: id, message_id: IMAGE_ID, inline: false });
    const token = data.download_url.split("/").at(-1) ?? "";

    expect((await download(`http://localhost/media/${"x".repeat(43)}`, server.port)).status).toBe(
      404,
    );
    expect((await download("http://localhost/media/short", server.port)).status).toBe(404);
    expect((await download(data.download_url, server.port, { method: "POST" })).status).toBe(405);
    expect((await download(data.download_url, server.port, { host: "evil.example" })).status).toBe(
      403,
    );
    expect(logs).toContain('"route":"/media"');
    expect(logs).not.toContain(token);
  });

  it("explains a message without a file, an unknown message and a disconnected account", async () => {
    const { id } = await connected();

    expect(await getMedia({ account_id: id, message_id: "false_1@c.us_nofile" })).toMatchObject({
      isError: true,
      content: [{ text: "This message has no file." }],
    });
    expect((await getMedia({ account_id: id, message_id: "false_1@c.us_GONE" })).isError).toBe(
      true,
    );

    const { data } = await getMedia({ account_id: id, message_id: IMAGE_ID, inline: false });
    await client.callTool({ name: "wa_disconnect_account", arguments: { account_id: id } });
    const reply = await download(data.download_url, server.port);
    expect(reply.status).toBe(409);
    expect(reply.body.toString()).toContain("not connected");
  });

  it.each(["1@c.us_A", "false_not-an-id", "false_1@c.us_"])(
    "rejects message ID %j",
    async (bad) => {
      const { id } = await connected();

      expect((await getMedia({ account_id: id, message_id: bad })).isError).toBe(true);
    },
  );
});

describe("media route", () => {
  function handlerFor(file: Partial<MediaFile> | Error, idleMs = 1_000) {
    const links = new MediaLinks();
    const { token } = links.create({ accountId: "acc_1", messageId: "false_1@c.us_A" });
    const manager = {
      port: () => ({
        openMedia: async () => {
          if (file instanceof Error) {
            throw file;
          }
          return {
            mimeType: "image/png",
            fileName: null,
            size: null,
            stream: Readable.from([]),
            ...file,
          };
        },
      }),
    } as unknown as Parameters<typeof createMediaHandler>[1];
    let errors = "";
    const logger = createLogger({
      write: (line: string) => {
        errors += line;
        return true;
      },
    });
    return {
      handler: createMediaHandler(links, manager, logger, idleMs),
      token,
      errors: () => errors,
    };
  }

  function fakeResponse() {
    const body = new PassThrough();
    const state = { status: 0, destroyed: false };
    const response = Object.assign(body, {
      setHeader: () => undefined,
      writeHead: (status: number) => {
        state.status = status;
        return response;
      },
    });
    body.on("close", () => {
      state.destroyed = true;
    });
    return { response: response as never, state };
  }

  it("answers 502 when WhatsApp fails in an unexpected way, and logs no detail", async () => {
    const { handler, token, errors } = handlerFor(new Error("private detail"));
    const { response, state } = fakeResponse();

    await handler(token, { method: "GET" } as never, response);

    expect(state.status).toBe(502);
    expect(errors()).toContain("media.open_failed");
    expect(errors()).not.toContain("private detail");
  });

  it("stops a download when WhatsApp stops sending", async () => {
    const { handler, token, errors } = handlerFor({ stream: new PassThrough() }, 20);
    const { response, state } = fakeResponse();

    await handler(token, { method: "GET" } as never, response);

    expect(state.status).toBe(200);
    expect(state.destroyed).toBe(true);
    expect(errors()).toContain("media.stream_failed");
  });
});

describe("readWithin", () => {
  it("returns the bytes of a stream within the limit", async () => {
    expect(await readWithin(Readable.from([Buffer.from("ab"), Buffer.from("c")]), 3)).toEqual(
      Buffer.from("abc"),
    );
  });

  it("stops at the limit, and accepts chunks that are not buffers", async () => {
    const stream = Readable.from([new Uint8Array([1, 2]), new Uint8Array([3, 4])]);

    expect(await readWithin(stream, 3)).toBeUndefined();
    expect(stream.destroyed).toBe(true);
  });
});
