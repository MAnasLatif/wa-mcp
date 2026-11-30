import { Buffer } from "node:buffer";
import { request as httpRequest } from "node:http";
import { type AddressInfo, createServer, type Server } from "node:net";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigurationError } from "./config/configuration.js";
import { createLogger } from "./logging/logger.js";
import { type RunningServer, SHUTDOWN_GRACE_MS, start } from "./startup.js";
import { DEFAULT_TIMEOUTS } from "./whatsapp/web-session.js";

const TOKEN = "test-token-".padEnd(64, "x");
const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
});

function variables(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "development",
    PUBLIC_URL: "https://wa.example.com",
    MCP_ACCESS_TOKEN: TOKEN,
    CHROME_PATH: process.execPath,
    R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
    R2_BUCKET: "wa-sessions",
    R2_ACCESS_KEY_ID: "example-access-key-id",
    R2_SECRET_ACCESS_KEY: "example-secret-access-key",
    SESSION_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
    ...overrides,
  };
}

interface Reply {
  readonly status: number;
  readonly body: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

/** Uses node:http, because fetch does not allow the Host header to be set. */
function send(
  port: number,
  options: { path?: string; method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: "127.0.0.1",
        port,
        agent: false,
        path: options.path ?? "/mcp",
        method: options.method ?? "POST",
        headers: {
          host: "localhost",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${TOKEN}`,
          ...options.headers,
        },
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, body, headers: response.headers }),
        );
      },
    );
    outgoing.on("error", reject);
    outgoing.end(options.body ?? (options.method === "GET" ? undefined : INITIALIZE));
  });
}

describe("start", () => {
  const running: RunningServer[] = [];
  const blockers: Server[] = [];
  let logs = "";

  async function run(overrides: NodeJS.ProcessEnv = {}, port = 0): Promise<RunningServer> {
    logs = "";
    const logger = createLogger({
      write: (line: string) => {
        logs += line;
        return true;
      },
    });
    const server = await start(variables(overrides), logger, { port });
    running.push(server);
    return server;
  }

  async function connect(port: number, mode: "legacy" | "auto", token = TOKEN): Promise<Client> {
    const client = new Client(
      { name: "test-client", version: "1.0.0" },
      { versionNegotiation: { mode } },
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    return client;
  }

  afterEach(async () => {
    await Promise.all(running.splice(0).map((server) => server.stop()));
    await Promise.all(
      blockers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
    );
  });

  it.each(["legacy", "auto"] as const)(
    "serves an official client (%s negotiation)",
    async (mode) => {
      const { port } = await run();

      const client = await connect(port, mode);

      expect(client.getServerVersion()?.name).toBe("whatsapp-mcp-server");
      expect(client.getInstructions()).toContain("untrusted data");
      await client.close();
    },
  );

  it("serves concurrent clients", async () => {
    const { port } = await run();

    const clients = await Promise.all(
      Array.from({ length: 10 }, (_, index) => connect(port, index % 2 ? "legacy" : "auto")),
    );

    expect(clients.map((client) => client.getServerVersion()?.name)).toEqual(
      Array(10).fill("whatsapp-mcp-server"),
    );
    await Promise.all(clients.map((client) => client.close()));
  });

  it("rejects an official client with a wrong token", async () => {
    const { port } = await run();

    await expect(connect(port, "legacy", "y".repeat(64))).rejects.toThrow();
  });

  it.each(["", "Bearer", `Bearer ${"y".repeat(64)}`, `Basic ${TOKEN}`, TOKEN])(
    "answers 401 to authorization %j, for every method",
    async (authorization) => {
      const { port } = await run();

      for (const method of ["POST", "GET", "DELETE", "PUT", "OPTIONS"]) {
        const reply = await send(port, { method, headers: { authorization } });
        expect(reply.status).toBe(401);
        expect(reply.headers["www-authenticate"]).toBe("Bearer");
        expect(reply.body).not.toContain("jsonrpc");
      }
    },
  );

  it("answers 401 without reading a large body", async () => {
    const { port } = await run();

    const reply = await send(port, {
      headers: { authorization: "Bearer wrong", connection: "keep-alive" },
      body: "x".repeat(1024),
    });

    expect(reply.status).toBe(401);
    expect(reply.headers["connection"]).toBe("close");
  });

  it.each(["evil.example", "wa.example.com.evil.example", "evil.example:80"])(
    "answers 403 to host %s",
    async (host) => {
      const { port } = await run();

      expect((await send(port, { headers: { host } })).status).toBe(403);
    },
  );

  it.each(["https://evil.example", "null", "https://wa.example.com.evil.example"])(
    "answers 403 to origin %s",
    async (origin) => {
      const { port } = await run();

      expect((await send(port, { headers: { origin } })).status).toBe(403);
    },
  );

  it("accepts the public host and origin", async () => {
    const { port } = await run();

    const reply = await send(port, {
      headers: { host: "wa.example.com", origin: "https://wa.example.com" },
    });

    expect(reply.status).toBe(200);
  });

  it("does not accept this computer as a host in production", async () => {
    const { port } = await run({ NODE_ENV: "production" });

    expect((await send(port, { headers: { host: "localhost" } })).status).toBe(403);
    expect((await send(port, { headers: { host: "wa.example.com" } })).status).toBe(200);
  });

  it("answers 413 to a request above the size limit", async () => {
    const { port } = await run();
    const body = JSON.stringify({ ...JSON.parse(INITIALIZE), padding: "x".repeat(1024 * 1024) });

    expect((await send(port, { body })).status).toBe(413);
  });

  it("answers a malformed body with a client error", async () => {
    const { port } = await run();

    const reply = await send(port, { body: "{" });

    expect(reply.status).toBe(400);
    expect(reply.body).not.toContain("at ");
  });

  it("reports health without a token, and nothing else", async () => {
    const { port } = await run();

    const reply = await send(port, {
      path: "/healthz",
      method: "GET",
      headers: { authorization: "", host: "anything" },
    });

    expect(reply).toMatchObject({ status: 200, body: '{"status":"ok"}' });
    expect((await send(port, { path: "/healthz", method: "POST" })).status).toBe(405);
  });

  it.each(["/", "/mcp/", "/mcp/x", "/MCP", "/healthz/x", "/..%2fmcp", "//mcp"])(
    "answers 404 to %s",
    async (path) => {
      const { port } = await run();

      expect((await send(port, { path, method: "GET" })).status).toBe(404);
    },
  );

  it("logs requests without tokens, paths or content", async () => {
    const { port } = await run();

    await send(port, { path: "/private-path?secret=1", method: "GET" });
    await send(port, { headers: { authorization: "Bearer wrong-token-value" } });
    await send(port);

    // A request is logged when its connection closes, which can be after the reply arrives.
    await vi.waitFor(() => expect(logs.match(/"event":"http.request"/g)).toHaveLength(3));
    for (const secret of [TOKEN, "wrong-token-value", "private-path", "secret=1", "clientInfo"]) {
      expect(logs).not.toContain(secret);
    }
  });

  it("stops, and refuses connections afterwards", async () => {
    const server = await run();
    await send(server.port);

    await server.stop();
    running.length = 0;

    await expect(send(server.port)).rejects.toThrow("ECONNREFUSED");
    expect(logs).toContain("server.stopped");
  });

  it("closes a request that does not finish within the grace period", async () => {
    const server = await start(variables(), createLogger({ write: () => true }), {
      port: 0,
      shutdownGraceMs: 50,
    });
    const unfinished = new Promise((resolve) => {
      const outgoing = httpRequest({
        host: "127.0.0.1",
        port: server.port,
        path: "/mcp",
        method: "POST",
        agent: false,
        headers: { host: "localhost", authorization: `Bearer ${TOKEN}`, "content-length": "100" },
      });
      outgoing.on("error", resolve);
      outgoing.write("{");
      outgoing.on("socket", (socket) => socket.once("connect", () => setTimeout(stop, 20)));
    });
    let stopped: Promise<void> | undefined;
    function stop(): void {
      stopped = server.stop();
    }

    expect(await unfinished).toBeInstanceOf(Error);
    await stopped;
  });

  it.each(["/nonexistent/chrome", "/tmp", "/etc/hosts"])(
    "rejects a browser path that is not an executable file: %s",
    async (path) => {
      await expect(run({ CHROME_PATH: path })).rejects.toThrow(
        "CHROME_PATH must point to an executable file",
      );
    },
  );

  it("closes everything within the 10 seconds that Docker allows", () => {
    expect(SHUTDOWN_GRACE_MS + DEFAULT_TIMEOUTS.openMs + DEFAULT_TIMEOUTS.closeMs).toBeLessThan(
      10_000,
    );
  });

  it("requests its health check while KEEP_AWAKE is on, and stops with the server", async () => {
    const fetch = vi.fn(async (_url: URL, _init: { signal: AbortSignal }) => ({
      ok: true,
      status: 200,
    }));
    const server = await start(
      variables({ KEEP_AWAKE: "on" }),
      createLogger({ write: () => true }),
      { port: 0, keepAwake: { intervalMs: 10, fetch } },
    );
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());

    await server.stop();
    const calls = fetch.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(fetch).toHaveBeenCalledTimes(calls);
    expect(String(fetch.mock.calls[0]?.[0])).toBe("https://wa.example.com/healthz");
  });

  it("does not request anything while KEEP_AWAKE is off", async () => {
    const fetch = vi.fn(async (_url: URL, _init: { signal: AbortSignal }) => ({
      ok: true,
      status: 200,
    }));
    const server = await start(variables(), createLogger({ write: () => true }), {
      port: 0,
      keepAwake: { intervalMs: 10, fetch },
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await server.stop();

    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects an invalid configuration", async () => {
    await expect(run({ MCP_ACCESS_TOKEN: "short" })).rejects.toThrow(ConfigurationError);
  });

  it("rejects a port that is in use", async () => {
    const blocker = createServer();
    blockers.push(blocker);
    await new Promise<void>((resolve) => blocker.listen(0, resolve));
    const { port } = blocker.address() as AddressInfo;

    await expect(run({}, port)).rejects.toMatchObject({ code: "EADDRINUSE" });
  });
});
