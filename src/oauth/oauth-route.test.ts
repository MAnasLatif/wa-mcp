import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Client,
  type OAuthClientProvider,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionEvents } from "../accounts/session.js";
import type { WhatsAppPort } from "../accounts/whatsapp-port.js";
import { createLogger } from "../logging/logger.js";
import { type RunningServer, start } from "../startup.js";
import { chat, FakePort, fakeSessionFactory } from "../testing/fake-whatsapp.js";
import { cookieOf, lastPin, unlock } from "../testing/owner-page.js";
import { isRedirectUri } from "./oauth-route.js";

const TOKEN = "test-token-".padEnd(64, "x");
const REDIRECT = "http://127.0.0.1:9/callback";
const VERIFIER = randomBytes(32).toString("base64url");
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

type Json = Record<string, unknown>;

describe("OAuth", () => {
  let server: RunningServer;
  let directory: string;
  let logs: string;
  let ports: Map<string, WhatsAppPort>;
  let work: string;
  let home: string;
  let clients: Client[];
  let events: SessionEvents[];

  async function boot(variables: NodeJS.ProcessEnv = {}, port = 0) {
    server = await start(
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
      {
        port,
        host: "127.0.0.1",
        dataDirectory: directory,
        createSession: fakeSessionFactory(ports, events),
      },
    );
  }

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "wa-mcp-oauth-route-"));
    logs = "";
    ports = new Map();
    clients = [];
    events = [];
    await boot();
    work = await connectedAccount("Work");
    home = await connectedAccount("Home");
  });

  afterEach(async () => {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  });

  const at = (path: string) => `http://127.0.0.1:${server.port}${path}`;
  const origin = () => ({ origin: "http://localhost" });

  async function mcp(token: string): Promise<Client> {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(at("/mcp")), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    clients.push(client);
    return client;
  }

  async function call(client: Client, name: string, args: Json = {}) {
    const result = await client.callTool({ name, arguments: args });
    return {
      isError: result.isError === true,
      text: (result.content as { text?: string }[]).map((item) => item.text ?? "").join(""),
      data: (result.structuredContent ?? {}) as Json,
    };
  }

  async function connectedAccount(name: string): Promise<string> {
    const owner = await mcp(TOKEN);
    const id = String((await call(owner, "wa_add_account", { name })).data["id"]);
    const port = new FakePort();
    port.chats = [chat("1@c.us", { name: `${name} chat` })];
    ports.set(id, port);
    await call(owner, "wa_connect_account", { account_id: id });
    events.at(-1)?.onReady();
    return id;
  }

  const form = (path: string, body: Json, headers: Record<string, string> = {}) =>
    fetch(at(path), {
      method: "POST",
      redirect: "manual",
      headers,
      body: new URLSearchParams(body as Record<string, string>),
    });

  async function register(metadata: Json = {}) {
    const response = await fetch(at("/oauth/register"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [REDIRECT],
        client_name: "Test client",
        token_endpoint_auth_method: "none",
        ...metadata,
      }),
    });
    return { status: response.status, data: (await response.json()) as Json };
  }

  function authorizeUrl(clientId: string, changes: Record<string, string | undefined> = {}) {
    const parameters: Record<string, string | undefined> = {
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      state: "the-state",
      resource: "http://localhost/mcp",
      ...changes,
    };
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(parameters)) {
      if (value !== undefined) {
        query.set(name, value);
      }
    }
    return at(`/oauth/authorize?${query}`);
  }

  async function requestId(url: string): Promise<string> {
    const html = await (await fetch(url)).text();
    return /name="request" value="([^"]+)"/.exec(html)?.[1] ?? "none";
  }

  async function decide(
    id: string,
    choices: [string, string][],
    headers: Record<string, string> = origin(),
    cookie?: string,
  ) {
    return fetch(at("/oauth/authorize"), {
      method: "POST",
      redirect: "manual",
      headers: { ...headers, ...(cookie === undefined ? {} : { cookie }) },
      body: new URLSearchParams([["request", id], ["decision", "approve"], ...choices]),
    });
  }

  /** Opens the consent page with a PIN in the Work account's own chat, as the owner does. */
  const consent = (request: string, base = at("")) =>
    unlock(`${base}/oauth/authorize`, server.port, ports.get(work) as FakePort, work, {
      hidden: { request },
    });

  async function codeFor(clientId: string, choices: [string, string][]): Promise<string> {
    const request = await requestId(authorizeUrl(clientId));
    const { cookie } = await consent(request);
    const response = await decide(request, choices, origin(), cookie);
    return new URL(response.headers.get("location") ?? "").searchParams.get("code") ?? "";
  }

  async function exchange(clientId: string, code: string, changes: Json = {}) {
    const response = await form("/oauth/token", {
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: REDIRECT,
      code_verifier: VERIFIER,
      ...changes,
    });
    return { status: response.status, data: (await response.json()) as Record<string, string> };
  }

  async function connect(...choices: [string, string][]) {
    const id = String((await register()).data["client_id"]);
    const { data } = await exchange(id, await codeFor(id, choices));
    return { id, access: data["access_token"] ?? "", refresh: data["refresh_token"] ?? "" };
  }

  it("lets the official SDK client discover, register, sign in and refresh", async () => {
    const saved: Record<string, unknown> = {};
    let authorization: URL | undefined;
    const provider = {
      redirectUrl: REDIRECT,
      clientMetadata: { redirect_uris: [REDIRECT], client_name: "SDK client" },
      clientInformation: () => saved["client"],
      saveClientInformation: (value: unknown) => {
        saved["client"] = value;
      },
      tokens: () => saved["tokens"],
      saveTokens: (value: unknown) => {
        saved["tokens"] = value;
      },
      redirectToAuthorization: (url: URL) => {
        authorization = url;
      },
      saveCodeVerifier: (value: string) => {
        saved["verifier"] = value;
      },
      codeVerifier: () => String(saved["verifier"]),
    } as unknown as OAuthClientProvider;
    const { port } = server;
    const variables = { PUBLIC_URL: `http://localhost:${port}` };
    const reboot = async () => {
      await server.stop();
      const before = events.length;
      await boot(variables, port);
      // The accounts connect again, so that the owner can get a PIN.
      for (const session of events.slice(before)) {
        session.onReady();
      }
    };
    await reboot();
    const url = new URL(`http://localhost:${port}/mcp`);
    const transport = new StreamableHTTPClientTransport(url, { authProvider: provider });
    await expect(
      new Client({ name: "sdk", version: "1" }).connect(transport),
    ).rejects.toBeInstanceOf(UnauthorizedError);

    expect(authorization?.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorization?.searchParams.get("resource")).toBe(url.href);
    const html = await (await fetch(authorization ?? "")).text();
    const id = /name="request" value="([^"]+)"/.exec(html)?.[1] ?? "";
    const { cookie } = await consent(id, `http://localhost:${port}`);
    const answer = await decide(
      id,
      [
        ["account", "all"],
        ["level", "read"],
      ],
      { origin: `http://localhost:${port}` },
      cookie,
    );
    const target = new URL(answer.headers.get("location") ?? "");
    await transport.finishAuth(target.searchParams);

    const client = new Client({ name: "sdk", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(url, { authProvider: provider }));
    clients.push(client);
    expect((await call(client, "wa_list_accounts")).data["accounts"]).toHaveLength(2);

    // A restart forgets access tokens, so the client has to refresh by itself.
    const before = saved["tokens"] as Record<string, string>;
    await client.close();
    await reboot();
    const again = new Client({ name: "sdk", version: "1" });
    await again.connect(new StreamableHTTPClientTransport(url, { authProvider: provider }));
    clients.push(again);
    expect((await call(again, "wa_list_accounts")).data["accounts"]).toHaveLength(2);
    const after = saved["tokens"] as Record<string, string>;
    expect(after["access_token"]).not.toBe(before["access_token"]);
    expect(after["refresh_token"]).not.toBe(before["refresh_token"]);
  });

  it("tells a client without a token where to sign in", async () => {
    const response = await fetch(at("/mcp"), { method: "POST" });

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="http://localhost/.well-known/oauth-protected-resource/mcp"',
    );
    for (const path of ["/mcp", ""]) {
      const metadata = await fetch(at(`/.well-known/oauth-protected-resource${path}`));
      expect(await metadata.json()).toMatchObject({
        resource: "http://localhost/mcp",
        authorization_servers: ["http://localhost"],
      });
    }
    const metadata = await fetch(at("/.well-known/oauth-authorization-server"));
    expect(await metadata.json()).toMatchObject({
      issuer: "http://localhost",
      code_challenge_methods_supported: ["S256"],
    });
    expect((await fetch(at("/oauth/token"), { method: "OPTIONS" })).status).toBe(204);
    expect((await fetch(at("/oauth/unknown"))).status).toBe(404);
  });

  it.each([
    "https://client.example/callback",
    "http://localhost:1234/callback",
    "http://[::1]:1/",
    "com.example.app:/callback",
  ])("accepts the redirect address %s", (value) => expect(isRedirectUri(value)).toBe(true));

  it.each([
    "http://client.example/callback",
    "https://client.example/#fragment",
    "https://user:pass@client.example/",
    "https://a;script-src/",
    "javascript:alert(1)",
    "data:text/html,x",
    "file:///etc/passwd",
    "app:/callback",
    "/relative",
    `https://client.example/${"x".repeat(2000)}`,
  ])("refuses the redirect address %s", async (value) => {
    expect(isRedirectUri(value)).toBe(false);
    expect(await register({ redirect_uris: [value] })).toMatchObject({
      status: 400,
      data: { error: "invalid_redirect_uri" },
    });
  });

  it("refuses broken and too many registrations", async () => {
    expect((await register({ client_name: "" })).data["error"]).toBe("invalid_client_metadata");
    expect((await register({ redirect_uris: [] })).status).toBe(400);
    expect((await register({ client_name: "x".repeat(20_000) })).status).toBe(400);
    for (let index = 0; index < 30; index += 1) {
      expect((await register()).status).toBe(201);
    }
    expect((await register()).status).toBe(429);
  });

  it("never sends the browser to an address that the client did not register", async () => {
    const id = String((await register()).data["client_id"]);
    for (const url of [
      authorizeUrl("client_unknown"),
      authorizeUrl(id, { redirect_uri: "https://evil.example/" }),
      authorizeUrl(id, { redirect_uri: `${REDIRECT}/` }),
      authorizeUrl(id, { redirect_uri: `${REDIRECT}?x=1` }),
      authorizeUrl(id, { redirect_uri: undefined }),
    ]) {
      const response = await fetch(url, { redirect: "manual" });
      expect(response.status).toBe(400);
      expect(response.headers.get("location")).toBeNull();
    }
  });

  it.each([
    ["code_challenge", undefined, "invalid_request"],
    ["code_challenge", "short", "invalid_request"],
    ["code_challenge_method", "plain", "invalid_request"],
    ["code_challenge_method", undefined, "invalid_request"],
    ["response_type", "token", "unsupported_response_type"],
    ["resource", "https://other.example/mcp", "invalid_target"],
  ])("refuses %s %s", async (name, value, error) => {
    const id = String((await register()).data["client_id"]);
    const response = await fetch(authorizeUrl(id, { [name]: value }), { redirect: "manual" });
    const target = new URL(response.headers.get("location") ?? "");

    expect(target.origin + target.pathname).toBe(REDIRECT);
    expect(target.searchParams.get("error")).toBe(error);
    expect(target.searchParams.get("state")).toBe("the-state");
    expect(target.searchParams.get("iss")).toBe("http://localhost");
  });

  it("names only the app before the PIN, and leaves every choice to the owner after it", async () => {
    const { data } = await register({ client_name: '<b onclick="x">Evil</b>' });
    const clientId = String(data["client_id"]);
    const response = await fetch(authorizeUrl(clientId));
    const gate = await response.text();

    expect(gate).toContain("&lt;b onclick=&quot;x&quot;&gt;Evil&lt;/b&gt;");
    expect(gate).toContain("127.0.0.1:9");
    expect(gate).toContain("Send PIN");
    expect(gate).not.toContain('name="account"');
    expect(gate).not.toContain('name="level"');
    expect(gate).not.toContain('name="manage"');
    expect(gate).not.toContain('name="password"');
    const policy = response.headers.get("content-security-policy");
    expect(policy).toContain("form-action 'self' http://127.0.0.1:9;");
    expect(policy).toContain("frame-ancestors 'none'");
    // Choices sent without the PIN choose nothing.
    const early = await decide(await requestId(authorizeUrl(clientId)), [
      ["account", "all"],
      ["level", "read"],
    ]);
    expect(early.status).toBe(403);
    expect(early.headers.get("location")).toBeNull();

    const page = async (url: string) => (await consent(await requestId(url))).reply.body;
    const html = await page(authorizeUrl(clientId));
    // With two accounts nothing is chosen, and reading or sending is left to the owner (#120).
    expect(html).not.toMatch(/ checked/);
    expect(html).toMatch(/value="read" required/);
    expect(html).not.toContain("default_account");
    const wide = await page(authorizeUrl(clientId, { scope: "wa.write" }));
    expect(wide).not.toMatch(/ checked/);
    expect(wide).toContain("asks to send.");
    // Managing is never chosen for the owner, also when the client asks for it.
    const managing = await page(authorizeUrl(clientId, { scope: "wa.write wa.manage" }));
    expect(managing).not.toMatch(/ checked/);
    expect(managing).toContain("<details open>");
    expect(managing).toContain("asks for it.");
  });

  it("allows an app with a PIN from the owner's own chat, alerts, and revokes it from the alert", async () => {
    const accountId = await connectedAccount("Personal");
    const port = ports.get(accountId) as FakePort;
    port.self = "923009998877@c.us";
    const clientId = String((await register()).data["client_id"]);
    const html = await (await fetch(authorizeUrl(clientId))).text();
    expect(html).toContain("+92 •••• 8877");
    const id = /name="request" value="([^"]+)"/.exec(html)?.[1] ?? "";
    const post = (fields: [string, string][], cookie?: string) =>
      fetch(at("/oauth/authorize"), {
        method: "POST",
        redirect: "manual",
        headers: { ...origin(), ...(cookie === undefined ? {} : { cookie }) },
        body: new URLSearchParams([["request", id], ...fields]),
      });

    const asked = await post([
      ["pin_account", accountId],
      ["owner_check", "send_pin"],
    ]);
    expect(await asked.text()).toContain("PIN sent to your own chat");
    const text = port.sent[0]?.text ?? "";
    expect(text).toContain('Opens the page that connects the app "Test client" (127.0.0.1:9).');
    const pin = lastPin(port);

    const wrong = await post([["pin", pin === "000000" ? "111111" : "000000"]]);
    expect(await wrong.text()).toContain("Wrong PIN. 4 tries are left.");
    const opened = await post([["pin", pin]]);
    const consentHtml = await opened.text();
    expect(consentHtml).toContain('name="level"');
    expect(consentHtml).toContain("Personal");
    const cookie = cookieOf({
      status: opened.status,
      body: "",
      headers: { "set-cookie": opened.headers.get("set-cookie") ?? "" },
    });

    const allowed = await decide(
      id,
      [
        ["account", accountId],
        ["level", "write"],
      ],
      origin(),
      cookie,
    );
    expect(allowed.status).toBe(303);
    const code = new URL(allowed.headers.get("location") ?? "").searchParams.get("code") ?? "";
    const { data } = await exchange(clientId, code);
    const access = data["access_token"] ?? "";
    expect(access).not.toBe("");

    const alert = port.sent[1]?.text ?? "";
    expect(alert).toContain(
      'App allowed: "Test client" (127.0.0.1:9), read and send; 1 account(s).',
    );
    const disable = /http:\/\/localhost\/disable\/[\w-]{43}/.exec(alert)?.[0] ?? "";
    expect(await (await fetch(at(new URL(disable).pathname))).text()).toContain("Revoke app");
    expect((await call(await mcp(access), "wa_list_accounts")).isError).toBe(false);

    const revoked = await fetch(at(new URL(disable).pathname), {
      method: "POST",
      headers: origin(),
      body: "",
    });
    expect(await revoked.text()).toContain("can no longer use your WhatsApp");
    await expect(mcp(access)).rejects.toThrow();
  });

  it("sends a denial back without a PIN, and forgets the request", async () => {
    const id = String((await register()).data["client_id"]);
    const request = await requestId(authorizeUrl(id));
    const response = await form(
      "/oauth/authorize",
      { request, decision: "deny" },
      { origin: "http://localhost" },
    );

    expect(response.headers.get("location")).toContain("error=access_denied");
    expect(
      (
        await decide(request, [
          ["account", "all"],
          ["level", "read"],
        ])
      ).status,
    ).toBe(404);
  });

  it.each(["https://evil.example", "null"])(
    "refuses the form from the origin %s",
    async (value) => {
      const id = String((await register()).data["client_id"]);
      const response = await decide(await requestId(authorizeUrl(id)), [["pin", "123456"]], {
        origin: value,
      });
      expect(response.status).toBe(403);
    },
  );

  it("refuses incomplete choices, and choices that reach further than they say", async () => {
    const id = String((await register()).data["client_id"]);
    const request = await requestId(authorizeUrl(id));
    const { cookie } = await consent(request);
    for (const choices of [
      [["level", "read"]],
      [
        ["account", "acc_0000000000000000"],
        ["level", "read"],
      ],
      [["account", work]],
      [
        ["account", work],
        ["level", "admin"],
      ],
    ] as [string, string][][]) {
      const response = await decide(request, choices, origin(), cookie);
      expect(response.status).toBe(400);
      expect(await response.text()).toContain('role="alert"');
    }
  });

  it("stops a request after five wrong PINs", async () => {
    const id = String((await register()).data["client_id"]);
    const request = await requestId(authorizeUrl(id));
    const port = ports.get(work) as FakePort;
    const post = (fields: [string, string][]) =>
      form("/oauth/authorize", Object.fromEntries([["request", request], ...fields]), origin());
    await post([
      ["pin_account", work],
      ["owner_check", "send_pin"],
    ]);
    const wrong = lastPin(port) === "000000" ? "111111" : "000000";

    for (let index = 0; index < 4; index += 1) {
      expect(await (await post([["pin", wrong]])).text()).toContain("tries are left");
    }
    const fifth = await post([["pin", wrong]]);
    expect(fifth.status).toBe(403);
    expect(await fifth.text()).toContain("Too many wrong PINs");
    expect((await post([["pin", lastPin(port)]])).status).toBe(404);
  });

  it("says to connect an account first when no account can get a PIN", async () => {
    for (const id of [work, home]) {
      (ports.get(id) as FakePort).self = null;
    }
    const clientId = String((await register()).data["client_id"]);

    const gate = await (await fetch(authorizeUrl(clientId))).text();

    expect(gate).toContain("Connect an account first");
    expect(gate).toContain("Don&#39;t allow");
    expect(gate).not.toContain("Send PIN");
  });

  it("exchanges a code once, only for the same client, address and verifier", async () => {
    const id = String((await register()).data["client_id"]);
    const other = String((await register()).data["client_id"]);
    const choices: [string, string][] = [
      ["account", "all"],
      ["level", "read"],
    ];
    for (const changes of [
      { code_verifier: randomBytes(32).toString("base64url") },
      { code_verifier: "" },
      { code_verifier: undefined },
      { redirect_uri: "http://127.0.0.1:9/other" },
      { client_id: other },
      { resource: "https://other.example" },
    ]) {
      const answer = await exchange(id, await codeFor(id, choices), changes);
      expect([400, 401]).toContain(answer.status);
      expect(answer.data["access_token"]).toBeUndefined();
    }
    const code = await codeFor(id, choices);
    const { status, data } = await exchange(id, code);
    expect(status).toBe(200);
    expect(data).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "wa.read" });
    expect((await exchange(id, code)).data["error"]).toBe("invalid_grant");
    expect((await fetch(at("/mcp"), bearer(data["access_token"] ?? ""))).status).toBe(401);
  });

  const bearer = (token: string) => ({
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });

  it("needs the secret of a confidential client, in the body or the header", async () => {
    const { data } = await register({ token_endpoint_auth_method: "client_secret_basic" });
    const id = String(data["client_id"]);
    const secret = String(data["client_secret"]);
    const code = await codeFor(id, [
      ["account", "all"],
      ["level", "read"],
    ]);

    expect((await exchange(id, code)).data["error"]).toBe("invalid_client");
    expect((await exchange(id, code, { client_secret: `${secret}x` })).status).toBe(401);
    const tokens = (await exchange(id, code, { client_secret: secret })).data;
    const basic = `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
    const refresh = { grant_type: "refresh_token", refresh_token: tokens["refresh_token"] };
    expect((await form("/oauth/token", refresh, { authorization: basic })).status).toBe(200);
    for (const bad of ["Basic bm9jb2xvbg==", "Basic !"]) {
      expect((await form("/oauth/token", refresh, { authorization: bad })).status).toBe(401);
    }
  });

  it("rotates refresh tokens, revokes tokens, and refuses other grants", async () => {
    const { id, access, refresh } = await connect(["account", "all"], ["level", "read"]);
    const renew = (token: string) =>
      form("/oauth/token", { grant_type: "refresh_token", refresh_token: token, client_id: id });
    const next = (await (await renew(refresh)).json()) as Record<string, string>;

    expect(next["refresh_token"]).not.toBe(refresh);
    expect((await form("/oauth/token", { grant_type: "password", client_id: id })).status).toBe(
      400,
    );
    expect((await form("/oauth/revoke", { token: access, client_id: "client_x" })).status).toBe(
      401,
    );
    const revoke = (token: string) => form("/oauth/revoke", { token, client_id: id });
    expect((await revoke("unknown")).status).toBe(200);
    expect((await revoke(access)).status).toBe(200);
    expect((await fetch(at("/mcp"), bearer(access))).status).toBe(401);
    expect((await revoke(next["refresh_token"] ?? "")).status).toBe(200);
    expect((await renew(next["refresh_token"] ?? "")).status).toBe(400);
    expect((await fetch(at("/mcp"), bearer(next["access_token"] ?? ""))).status).toBe(401);
  });

  it("gives a reading client only its accounts, and no tool that sends or manages", async () => {
    const { access } = await connect(["account", work], ["level", "read"]);
    const client = await mcp(access);
    const names = (await client.listTools()).tools.map(({ name }) => name);

    expect(names).toContain("wa_list_chats");
    for (const { name, annotations } of (await client.listTools()).tools) {
      expect([
        name,
        annotations?.readOnlyHint === true || name === "wa_set_default_account",
      ]).toEqual([name, true]);
    }
    for (const name of [
      "wa_send_message",
      "wa_add_account",
      "wa_get_sign_in_code",
      "wa_list_clients",
      "wa_revoke_client",
      "wa_get_approval",
    ]) {
      expect(names).not.toContain(name);
      await expect(call(client, name, { account_id: work })).rejects.toThrow("not found");
    }
    const listed = await call(client, "wa_list_accounts");
    expect(listed.data).toMatchObject({ accounts: [{ id: work }], default_account_id: work });
    expect(listed.data["accounts"]).toHaveLength(1);
    expect((await call(client, "wa_list_chats")).text).toContain("Work chat");
    const refused = await call(client, "wa_list_chats", { account_id: home });
    expect(refused.text).toContain("did not allow");
    expect(refused.text).not.toContain("Home chat");
    expect(
      (await call(client, "wa_set_default_account", { default_account_id: home })).isError,
    ).toBe(true);
  });

  it("sends only from its accounts, and never from the default account by itself", async () => {
    const { access } = await connect(["account", work], ["level", "write"]);
    const client = await mcp(access);
    const message = { chat_id: "1@c.us", text: "Hi" };

    expect((await call(client, "wa_send_message", message)).isError).toBe(true);
    expect(
      (await call(client, "wa_send_message", { ...message, account_id: home })).text,
    ).toContain("did not allow");
    expect(
      (await call(client, "wa_send_message", { ...message, account_id: work })).data["status"],
    ).toBe("sent");
    // Only the alert about the new app went to Work's own chat, besides the message.
    const toChats = (id: string) =>
      (ports.get(id) as FakePort).sent.filter(({ chatId }) => chatId === "1@c.us");
    expect(toChats(home)).toEqual([]);
    expect(toChats(work)).toHaveLength(1);
  });

  it("gives a manager all accounts, and reads by default only the one account it can use", async () => {
    const manager = await mcp(
      (await connect(["account", work], ["level", "read"], ["manage", "yes"])).access,
    );
    const managed = await call(manager, "wa_list_accounts");
    expect(managed.data["accounts"]).toHaveLength(2);
    expect(managed.data["default_account_id"]).toBeNull();

    // A repeated account counts once, and a default account sent by the form is ignored.
    const reader = await mcp(
      (
        await connect(
          ["account", home],
          ["account", home],
          ["level", "read"],
          ["default_account", work],
        )
      ).access,
    );
    expect((await call(reader, "wa_list_accounts")).data).toMatchObject({
      accounts: [{ id: home }],
      default_account_id: home,
    });
  });

  it("keeps each client's default account apart", async () => {
    const first = await mcp((await connect(["account", "all"], ["level", "read"])).access);
    const second = await mcp((await connect(["account", "all"], ["level", "read"])).access);

    expect((await call(first, "wa_list_chats")).text).toContain("wa_set_default_account");
    await call(first, "wa_set_default_account", { default_account_id: home });
    expect((await call(first, "wa_list_chats")).text).toContain("Home chat");
    expect((await call(second, "wa_list_chats")).isError).toBe(true);
    const owner = await mcp(TOKEN);
    await call(owner, "wa_set_default_account", { default_account_id: work });
    expect((await call(owner, "wa_list_chats")).text).toContain("Work chat");
    await call(owner, "wa_set_default_account", { default_account_id: null });
    expect((await call(owner, "wa_list_chats")).isError).toBe(true);
  });

  it("lets a managing client list and revoke clients, at once for the revoked one", async () => {
    const { id, access } = await connect(["account", work], ["level", "write"]);
    const manager = await mcp(
      (await connect(["account", "all"], ["level", "read"], ["manage", "yes"])).access,
    );

    expect((await call(manager, "wa_list_clients")).data["clients"]).toContainEqual(
      expect.objectContaining({
        client_id: id,
        returns_to: "127.0.0.1:9",
        accounts: [work],
        may_send_and_change: true,
        may_manage: false,
      }),
    );
    const listed = (await call(manager, "wa_list_clients")).data["clients"] as Array<
      Record<string, string>
    >;
    const entry = listed.find((client) => client["client_id"] === id);
    expect(Date.parse(entry?.["ends_if_unused_at"] ?? "")).toBeGreaterThan(
      Date.parse(entry?.["last_renewed_at"] ?? ""),
    );
    expect(entry?.["last_renewed_at"]).toBe(entry?.["approved_at"]);
    expect((await call(manager, "wa_revoke_client", { client_id: id })).data["status"]).toBe(
      "revoked",
    );
    expect((await fetch(at("/mcp"), bearer(access))).status).toBe(401);
    expect((await call(manager, "wa_revoke_client", { client_id: id })).isError).toBe(true);
  });

  it("logs no token, code, secret, PIN or name", async () => {
    const { id, access, refresh } = await connect(["account", "all"], ["level", "read"]);
    await codeFor(id, [
      ["account", "all"],
      ["level", "read"],
    ]);

    for (const value of [access, refresh, "Test client", "the-state", CHALLENGE]) {
      expect(logs).not.toContain(value);
    }
  });
});
