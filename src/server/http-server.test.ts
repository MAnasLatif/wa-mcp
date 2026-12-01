import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { McpHttpHandler } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger } from "../logging/logger.js";
import { createHttpServer } from "./http-server.js";
import { createMcpRequestHandler } from "./mcp-server.js";

const TOKEN = "test-token-".padEnd(64, "x");

describe("createHttpServer", () => {
  let server: Server | undefined;
  let logs = "";

  async function post(handler: McpHttpHandler): Promise<Response> {
    logs = "";
    const logger = createLogger({
      write: (line: string) => {
        logs += line;
        return true;
      },
    });
    server = createHttpServer({
      publicUrl: new URL("http://localhost"),
      accessToken: TOKEN,
      allowLocal: true,
      handler,
      logger,
    });
    const listening = server;
    // Another program on a loopback address with the same port would get the requests.
    await new Promise<void>((resolve) => listening.listen(0, "127.0.0.1", resolve));
    const { port } = listening.address() as AddressInfo;
    return fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: "{}",
    });
  }

  function handlerThat(respond: () => Promise<Response>): McpHttpHandler {
    return {
      ...createMcpRequestHandler([], () => undefined, createLogger({ write: () => true })),
      fetch: respond,
    };
  }

  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
  });

  it("answers 500 without detail when the protocol handler fails", async () => {
    const response = await post(
      handlerThat(() => Promise.reject(new Error("private detail of the failure"))),
    );

    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("private detail");
    expect(logs).toContain("mcp.request_failed");
    expect(logs).not.toContain("private detail");
  });

  it("reveals nothing when a response fails after it has started", async () => {
    // The second chunk is requested only after the first one has been read.
    let chunks = 0;
    const body = new ReadableStream({
      pull(controller) {
        chunks += 1;
        if (chunks === 1) {
          controller.enqueue(new TextEncoder().encode("started"));
        } else {
          controller.error(new Error("private detail of the failure"));
        }
      },
    });

    const response = await post(handlerThat(() => Promise.resolve(new Response(body))));

    expect(await response.text()).toBe("started");
    expect(logs).not.toContain("private detail");
  });
});

describe("icons", () => {
  let server: Server | undefined;

  afterEach(async () => {
    await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
    server = undefined;
  });

  async function open(path: string, method = "GET"): Promise<Response> {
    const handler = createMcpRequestHandler(
      [],
      () => undefined,
      createLogger({ write: () => true }),
    );
    server = createHttpServer({
      publicUrl: new URL("http://localhost"),
      accessToken: TOKEN,
      allowLocal: true,
      handler,
      logger: createLogger({ write: () => true }),
    });
    const listening = server;
    await new Promise<void>((resolve) => listening.listen(0, "127.0.0.1", resolve));
    const { port } = listening.address() as AddressInfo;
    return fetch(`http://127.0.0.1:${port}${path}`, { method });
  }

  it.each([
    ["/favicon.ico", "image/x-icon"],
    ["/apple-touch-icon.png", "image/png"],
    ["/logo-96.png", "image/png"],
    ["/logo-512.png", "image/png"],
  ])("serves %s without a token, cached and sandboxed", async (path, type) => {
    const response = await open(path);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(type);
    expect(response.headers.get("cache-control")).toBe("public, max-age=604800");
    expect(response.headers.get("content-security-policy")).toContain("sandbox");
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(100);
  });

  it("answers HEAD without a body, and refuses other methods", async () => {
    const head = await open("/favicon.ico", "HEAD");
    expect(head.status).toBe(200);
    expect((await head.arrayBuffer()).byteLength).toBe(0);
    await new Promise((resolve) => server?.close(resolve));

    expect((await open("/favicon.ico", "POST")).status).toBe(405);
  });
});
