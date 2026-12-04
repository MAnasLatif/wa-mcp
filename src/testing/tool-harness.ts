import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { SessionEvents } from "../accounts/session.js";
import type { WhatsAppPort } from "../accounts/whatsapp-port.js";
import { createLogger } from "../logging/logger.js";
import { type RunningServer, start } from "../startup.js";
import { FakePort, fakeSessionFactory } from "./fake-whatsapp.js";
import { page, unlock } from "./owner-page.js";

const TOKEN = "test-token-".padEnd(64, "x");

export interface ToolResult {
  readonly isError: boolean;
  readonly text: string;
  readonly data: Record<string, unknown>;
}

export interface Harness {
  readonly server: RunningServer;
  readonly logs: () => string;
  call(name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  /** The names of every registered tool. */
  toolNames(): Promise<string[]>;
  /** Every registered tool with its annotations. */
  tools(): Promise<{ name: string; annotations: Record<string, unknown> }[]>;
  /** Adds an account, connects it to a fake WhatsApp, and returns both. */
  connected(name?: string): Promise<{ id: string; port: FakePort }>;
  /** Opens an approval page with a PIN in the first account's own chat, and approves. */
  approve(url: string): Promise<void>;
  stop(): Promise<void>;
}

/** Starts the real server with fake WhatsApp sessions, and an official MCP client. */
export async function startHarness(variables: NodeJS.ProcessEnv = {}): Promise<Harness> {
  const dataDirectory = await mkdtemp(join(tmpdir(), "wa-mcp-tools-"));
  const ports = new Map<string, WhatsAppPort>();
  const events: SessionEvents[] = [];
  let logs = "";
  let owner: { id: string; port: FakePort } | undefined;
  const server = await start(
    {
      NODE_ENV: "development",
      PUBLIC_URL: "http://localhost",
      MCP_ACCESS_TOKEN: TOKEN,
      ...variables,
    },
    createLogger({
      write: (line: string) => {
        logs += line;
        return true;
      },
    }),
    { port: 0, host: "127.0.0.1", dataDirectory, createSession: fakeSessionFactory(ports, events) },
  );
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
    }),
  );

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolResult> => {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as { text?: string }[];
    return {
      isError: result.isError === true,
      text: content.map((item) => item.text ?? "").join(""),
      data: (result.structuredContent ?? {}) as Record<string, unknown>,
    };
  };

  return {
    server,
    logs: () => logs,
    call,
    async toolNames() {
      return (await client.listTools()).tools.map((tool) => tool.name);
    },
    async tools() {
      return (await client.listTools()).tools.map(({ name, annotations }) => ({
        name,
        annotations: { ...annotations },
      }));
    },
    async connected(name = "Personal") {
      const added = await call("wa_add_account", { name });
      const id = String(added.data["id"]);
      const port = new FakePort();
      ports.set(id, port);
      await call("wa_connect_account", { account_id: id });
      events.at(-1)?.onReady();
      owner ??= { id, port };
      return { id, port };
    },
    async approve(url) {
      if (owner === undefined) {
        throw new Error("Connect an account first.");
      }
      const { cookie } = await unlock(url, server.port, owner.port, owner.id);
      await page(url, server.port, { cookie, form: { decision: "approve" } });
    },
    async stop() {
      await client.close();
      await server.stop();
      await rm(dataDirectory, { recursive: true, force: true });
    },
  };
}
