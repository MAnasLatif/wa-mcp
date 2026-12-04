import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionEvents } from "../accounts/session.js";
import { createLogger } from "../logging/logger.js";
import { type RunningServer, start } from "../startup.js";
import { FakePort, fakeSession } from "../testing/fake-whatsapp.js";
import { page, unlock } from "../testing/owner-page.js";

const TOKEN = "test-token-".padEnd(64, "x");

describe("sign-in page and pairing code", () => {
  let server: RunningServer;
  let client: Client;
  let sessions: SessionEvents[];
  let ports: FakePort[];
  let dataDirectory: string;
  let logs: string;

  beforeEach(async () => {
    dataDirectory = await mkdtemp(join(tmpdir(), "wa-mcp-sign-in-"));
    sessions = [];
    ports = [];
    logs = "";
    server = await start(
      {
        NODE_ENV: "development",
        PUBLIC_URL: "http://localhost",
        MCP_ACCESS_TOKEN: TOKEN,
      },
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
        createSession: (_accountId, events) => {
          sessions.push(events);
          const port = new FakePort();
          ports.push(port);
          return fakeSession(port);
        },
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

  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args });
    return {
      isError: result.isError === true,
      text: (result.content as { text?: string }[]).map((item) => item.text ?? "").join(""),
    };
  }

  async function waitingAccount(): Promise<string> {
    const added = await client.callTool({ name: "wa_add_account", arguments: { name: "Work" } });
    const id = String((added.structuredContent as { id: string }).id);
    await call("wa_connect_account", { account_id: id });
    sessions[0]?.onQrCode("2@code-one");
    return id;
  }

  function pathOf(text: string): string {
    const url = /http:\/\/localhost(\/sign-in\/[A-Za-z0-9_-]{43})/.exec(text)?.[1];
    if (url === undefined) {
      throw new Error("No sign-in link.");
    }
    return url;
  }

  function open(path: string, init: RequestInit = {}) {
    return fetch(`http://127.0.0.1:${server.port}${path}`, init);
  }

  /** fetch cannot send another host, so this asks with node:http. */
  function statusWithHost(path: string, host: string): Promise<number | undefined> {
    return new Promise((resolve, reject) => {
      request({ port: server.port, host: "127.0.0.1", path, headers: { host } }, (response) => {
        response.resume();
        resolve(response.statusCode);
      })
        .on("error", reject)
        .end();
    });
  }

  it("links to a page that shows the current code, until the account is signed in", async () => {
    const id = await waitingAccount();
    const path = pathOf((await call("wa_get_sign_in_code", { account_id: id })).text);
    expect(pathOf((await call("wa_get_sign_in_code", { account_id: id })).text)).toBe(path);

    const waiting = await open(path);
    expect(waiting.status).toBe(200);
    expect(waiting.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(waiting.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(waiting.headers.get("x-frame-options")).toBe("DENY");
    expect(waiting.headers.get("cache-control")).toBe("no-store");
    expect(await waiting.text()).toContain("<svg");

    sessions[0]?.onSigningIn();
    sessions[0]?.onReady();
    const done = await open(path);
    expect(await done.text()).toContain("Signed in.");
    expect((await open(path)).status).toBe(404);
    expect(logs).not.toContain(path.slice("/sign-in/".length));
  });

  it("returns a pairing code, and the page shows it", async () => {
    const id = await waitingAccount();

    const asked = await call("wa_request_pairing_code", {
      account_id: id,
      phone_number: "+92 300 1234567",
    });

    expect(asked.text).toContain("Pairing code: ABCD-1234.");
    expect(await (await open(pathOf(asked.text))).text()).toContain(">ABCD-1234<");
    expect((await call("wa_get_sign_in_code", { account_id: id })).text).toContain(
      "Pairing code: ABCD-1234.",
    );
  });

  it("refuses a pairing code before the account waits for sign-in, and a bad number", async () => {
    const added = await client.callTool({ name: "wa_add_account", arguments: { name: "Work" } });
    const id = String((added.structuredContent as { id: string }).id);

    expect(
      (await call("wa_request_pairing_code", { account_id: id, phone_number: "+92 300 1234567" }))
        .text,
    ).toContain("only while the account waits");
    expect(
      (await call("wa_request_pairing_code", { account_id: id, phone_number: "call me" })).isError,
    ).toBe(true);
  });

  it("says on the page when the phone is signing in", async () => {
    const id = await waitingAccount();
    const path = pathOf((await call("wa_get_sign_in_code", { account_id: id })).text);

    sessions[0]?.onSigningIn();

    expect(await (await open(path)).text()).toContain("Scan complete.");
  });

  it("answers only GET and HEAD on the public host, and nothing for unknown links", async () => {
    const id = await waitingAccount();
    const path = pathOf((await call("wa_get_sign_in_code", { account_id: id })).text);

    const head = await open(path, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect((await open(path, { method: "POST" })).status).toBe(405);
    expect(await statusWithHost(path, "evil.example")).toBe(403);
    expect((await open("/sign-in/short")).status).toBe(404);
    expect((await open(`/sign-in/${"x".repeat(43)}`)).status).toBe(404);
  });

  it("stops the link of a removed account", async () => {
    const id = await waitingAccount();
    const path = pathOf((await call("wa_get_sign_in_code", { account_id: id })).text);
    // The PIN for the approval goes to another account, which is connected.
    const home = await client.callTool({ name: "wa_add_account", arguments: { name: "Home" } });
    const homeId = String((home.structuredContent as { id: string }).id);
    await call("wa_connect_account", { account_id: homeId });
    sessions[1]?.onReady();
    const asked = await client.callTool({
      name: "wa_remove_account",
      arguments: { account_id: id },
    });
    const approval = String((asked.structuredContent as { approval_url: string }).approval_url);
    const { cookie } = await unlock(approval, server.port, ports[1] as FakePort, homeId);
    await page(approval, server.port, { cookie, form: { decision: "approve" } });

    expect((await open(path)).status).toBe(404);
  });
});
