import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SECURITY_PREFIX } from "../accounts/security-messages.js";
import type { SessionEvents } from "../accounts/session.js";
import type { SendRequest, WhatsAppPort } from "../accounts/whatsapp-port.js";
import { createLogger } from "../logging/logger.js";
import { type RunningServer, start } from "../startup.js";
import { chat, FakePort, fakeSessionFactory, message } from "../testing/fake-whatsapp.js";
import { cookieOf, lastPin, page, unlock } from "../testing/owner-page.js";
import { sign } from "../webhooks/signature.js";

/**
 * Waits for deliveries over real HTTP and real timers, which take longer when every test file
 * runs at once (#99).
 */
function eventually<T>(check: () => T | Promise<T>): Promise<T> {
  return vi.waitFor(check, { timeout: 5_000, interval: 20 });
}

const TOKEN = "test-token-".padEnd(64, "x");
function form(fields: ReadonlyArray<readonly [string, string]>): string {
  return new URLSearchParams(fields as Array<[string, string]>).toString();
}

interface Delivery {
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

describe("webhook tools and setup page", () => {
  let server: RunningServer | undefined;
  let client: Client | undefined;
  let receiver: Server | undefined;
  let dataDirectory: string;
  let events: SessionEvents[];
  let deliveries: Delivery[];
  let endpoint: string;
  let logs: string;

  let owner: { id: string; port: FakePort; serverPort: number };

  async function boot(): Promise<{ id: string; port: FakePort; serverPort: number }> {
    dataDirectory = await mkdtemp(join(tmpdir(), "wa-mcp-webhook-tools-"));
    const ports = new Map<string, WhatsAppPort>();
    events = [];
    deliveries = [];
    logs = "";
    receiver = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        deliveries.push({ headers: request.headers, body });
        response.writeHead(204).end();
      });
    });
    await new Promise<void>((resolve) => receiver?.listen(0, "127.0.0.1", resolve));
    endpoint = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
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
        createSession: fakeSessionFactory(ports, events),
      },
    );
    client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
      }),
    );
    const added = await call("wa_add_account", { name: "Personal" });
    const id = String(added.data["id"]);
    const port = new FakePort();
    port.chats = [
      chat("923001234567@c.us", { name: "Ali <b>", lastActivity: "2026-12-01T09:00:00.000Z" }),
      chat("1203630@g.us", { name: "Family", lastActivity: "2026-12-01T10:00:00.000Z" }),
      chat("status@broadcast", { name: "Status" }),
    ];
    ports.set(id, port);
    await call("wa_connect_account", { account_id: id });
    events.at(-1)?.onReady();
    owner = { id, port, serverPort: server.port };
    return owner;
  }

  /** Opens an owner page with a PIN from the owner's own chat, as the owner does. */
  const open = (url: string) => unlock(url, owner.serverPort, owner.port, owner.id);

  /** Opens the setup page and posts the form, as the owner does. */
  async function submit(url: string, fields: ReadonlyArray<readonly [string, string]>) {
    const { cookie } = await open(url);
    return page(url, owner.serverPort, { origin: "http://localhost", cookie, body: form(fields) });
  }

  afterEach(async () => {
    await client?.close();
    await server?.stop();
    receiver?.closeAllConnections();
    await new Promise((resolve) => receiver?.close(resolve) ?? resolve(undefined));
    await rm(dataDirectory, { recursive: true, force: true });
    client = undefined;
    server = undefined;
    receiver = undefined;
  });

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await (client as Client).callTool({ name, arguments: args });
    const content = result.content as { text?: string }[];
    return {
      isError: result.isError === true,
      text: content.map((item) => item.text ?? "").join(""),
      data: (result.structuredContent ?? {}) as Record<string, unknown>,
    };
  }

  async function setupLink(accountId: string, webhookId?: string): Promise<string> {
    const result = await call("wa_get_webhook_setup_link", {
      account_id: accountId,
      ...(webhookId === undefined ? {} : { webhook_id: webhookId }),
    });
    expect(result.isError).toBe(false);
    expect(result.data).toMatchObject({ human_only: true });
    expect(String(result.data["next_step"])).toContain("Never open");
    return String(result.data["url"]);
  }

  const OWN_SECRET = "my own signing secret";

  function receive(chatId: string, body = "Hello"): void {
    events.at(-1)?.onMessage({
      message: message(chatId, 1, body),
      chatIds: async () => [chatId],
    });
  }

  it("adds a webhook on the page, delivers matching messages, and manages it from the chat", async () => {
    const { id, serverPort } = await boot();
    const url = await setupLink(id);
    expect(url).toMatch(/^http:\/\/localhost\/webhooks\/[A-Za-z0-9_-]{43}$/);

    // The link alone shows only the PIN step: no chat, group or form.
    const gate = await page(url, serverPort);
    expect(gate.status).toBe(200);
    expect(gate.body).toContain("Add a webhook");
    expect(gate.body).toContain("Send PIN");
    expect(gate.body).not.toContain("Family");
    expect(gate.body).not.toContain("Ali");
    expect(gate.body).not.toContain('name="url"');

    const { reply: shown } = await open(url);
    expect(shown.status).toBe(200);
    expect(shown.body).toContain("Add a webhook");
    expect(shown.body).toContain("Ali &lt;b&gt;");
    expect(shown.body).not.toContain("Ali <b>");
    expect(shown.body).toContain('value="1203630@g.us"');
    expect(shown.body).not.toContain("status@broadcast");

    const saved = await submit(url, [
      ["name", "Orders"],
      ["url", endpoint],
      ["chats", "selected"],
      ["chat", "923001234567@c.us"],
      ["other_chats", "555@lid\n"],
      ["headers", "Authorization: Bearer receiver-token"],
      ["secret", OWN_SECRET],
      ["action", "save"],
    ]);
    expect(saved.status).toBe(200);
    expect(saved.body).toContain("Webhook added");
    expect(saved.body).toContain("Authorization");
    expect(saved.body).not.toContain("receiver-token");
    expect(saved.body).not.toContain(OWN_SECRET);
    const secret = OWN_SECRET;
    expect((await page(url, serverPort)).status).toBe(404);

    receive("923001234567@c.us");
    receive("1203630@g.us", "Not for the webhook");
    await eventually(() => expect(deliveries).toHaveLength(1));
    const [delivery] = deliveries as [Delivery];
    const deliveryId = String(delivery.headers["webhook-id"]);
    expect(delivery.headers["webhook-signature"]).toBe(
      sign(secret, deliveryId, Number(delivery.headers["webhook-timestamp"]), delivery.body),
    );
    expect(JSON.parse(delivery.body).data.message_id).toBe("false_923001234567@c.us_1");
    expect(delivery.body).not.toContain("Hello");
    expect(delivery.headers["authorization"]).toBe("Bearer receiver-token");

    const listed = await call("wa_list_webhooks");
    expect(listed.data).toMatchObject({
      count: 1,
      webhooks: [
        {
          account_id: id,
          name: "Orders",
          endpoint_host: new URL(endpoint).host,
          all_chats: false,
          chats: [
            { id: "923001234567@c.us", name: "Ali <b>" },
            { id: "555@lid", name: null },
          ],
          header_names: ["Authorization"],
          signed: true,
          enabled: true,
        },
      ],
    });
    expect(listed.text).not.toContain(secret);
    expect(listed.text).not.toContain("receiver-token");
    expect(listed.text).not.toContain("/hook");
    const webhookId = String((listed.data["webhooks"] as Array<{ id: string }>)[0]?.id);

    await eventually(async () =>
      expect(
        (await call("wa_list_webhook_deliveries", { webhook_id: webhookId })).data,
      ).toMatchObject({ deliveries: [{ id: deliveryId, state: "delivered", last_status: 204 }] }),
    );
    const history = await call("wa_list_webhook_deliveries", { webhook_id: webhookId });
    expect(history.text).not.toContain("Hello");

    const tested = await call("wa_test_webhook", { webhook_id: webhookId });
    expect(tested.data).toMatchObject({ ok: true, status: 204 });
    expect(JSON.parse(deliveries[1]?.body ?? "{}").type).toBe("webhook.test");

    const paused = await call("wa_set_webhook_enabled", { webhook_id: webhookId, enabled: false });
    expect(paused.data).toMatchObject({ enabled: false, disabled_reason: "paused" });
    receive("923001234567@c.us");
    const resumed = await call("wa_set_webhook_enabled", { webhook_id: webhookId, enabled: true });
    expect(resumed.data).toMatchObject({ enabled: true, disabled_reason: null });

    const deleted = await call("wa_delete_webhook", { webhook_id: webhookId });
    expect(deleted.data).toMatchObject({ deleted: true, name: "Orders" });
    expect((await call("wa_list_webhooks")).data).toMatchObject({ count: 0, webhooks: [] });
    expect((await call("wa_delete_webhook", { webhook_id: webhookId })).text).toContain(
      "no webhook with this ID",
    );
    expect(deliveries).toHaveLength(2);
    expect(logs).not.toContain(secret);
    expect(logs).not.toContain("receiver-token");
    expect(logs).not.toContain(endpoint);
    expect(logs).not.toContain("Hello");
  });

  it("changes a webhook on its own link, keeps or removes its credentials, and deletes it there", async () => {
    const { id, serverPort } = await boot();
    const created = await submit(await setupLink(id), [
      ["name", "Orders"],
      ["url", endpoint],
      ["chats", "all"],
      ["headers", "X-Api-Key: one"],
      ["secret", OWN_SECRET],
    ]);
    const webhookId = String(/whk_[0-9a-f]{16}/.exec(created.body)?.[0]);

    const editUrl = await setupLink(id, webhookId);
    expect((await page(editUrl, serverPort)).body).not.toContain(endpoint);
    const { reply: shown } = await open(editUrl);
    expect(shown.body).toContain("Change a webhook");
    expect(shown.body).toContain(`value="${endpoint}"`);
    expect(shown.body).toContain('value="all" checked');
    expect(shown.body).toContain("X-Api-Key");
    expect(shown.body).not.toContain("one</");
    expect(shown.body).not.toContain(OWN_SECRET);

    const kept = await submit(editUrl, [
      ["name", "Sales"],
      ["url", endpoint],
      ["chats", "all"],
    ]);
    expect(kept.body).toContain("Webhook changed");
    expect((await call("wa_list_webhooks")).data).toMatchObject({
      webhooks: [{ name: "Sales", header_names: ["X-Api-Key"], signed: true }],
    });

    await submit(await setupLink(id, webhookId), [
      ["name", "Sales"],
      ["url", endpoint],
      ["chats", "all"],
      ["remove_headers", "yes"],
      ["remove_secret", "yes"],
    ]);
    expect((await call("wa_list_webhooks")).data).toMatchObject({
      webhooks: [{ header_names: [], signed: false }],
    });

    const removed = await submit(await setupLink(id, webhookId), [["action", "delete"]]);
    expect(removed.body).toContain("Webhook deleted");
    expect((await call("wa_list_webhooks")).data["count"]).toBe(0);
  });

  it("creates a webhook with only a name and an address, and chooses its chats in the chat", async () => {
    const { id } = await boot();
    const created = await submit(await setupLink(id), [
      ["name", "Orders"],
      ["url", endpoint],
    ]);
    expect(created.body).toContain("None yet");
    const webhookId = String(/whk_[0-9a-f]{16}/.exec(created.body)?.[0]);
    receive("923001234567@c.us", "Before");

    const added = await call("wa_set_webhook_chats", {
      webhook_id: webhookId,
      add: ["923001234567@c.us", "1203630@g.us"],
    });
    expect(added.data).toMatchObject({
      chats: [
        { id: "923001234567@c.us", name: "Ali <b>" },
        { id: "1203630@g.us", name: "Family" },
      ],
    });
    receive("1203630@g.us", "In the group");
    await eventually(() => expect(deliveries).toHaveLength(1));
    expect(JSON.parse(deliveries[0]?.body ?? "{}").data.chat_id).toBe("1203630@g.us");
    expect(deliveries[0]?.headers["webhook-signature"]).toBeUndefined();

    const removed = await call("wa_set_webhook_chats", {
      webhook_id: webhookId,
      remove: ["1203630@g.us"],
    });
    expect(removed.data["chats"]).toHaveLength(1);
    const all = await call("wa_set_webhook_chats", { webhook_id: webhookId, all_chats: true });
    expect(all.data["all_chats"]).toBe(true);
    expect((await call("wa_set_webhook_chats", { webhook_id: webhookId })).text).toContain(
      "Name chats to add or remove",
    );
    expect(
      (await call("wa_set_webhook_chats", { webhook_id: webhookId, add: ["status@broadcast"] }))
        .isError,
    ).toBe(true);
  });

  it("opens with a PIN in the owner's own chat, which no client can read, and alerts after", async () => {
    const { id, port, serverPort } = await boot();
    const self = "923009998877@c.us";
    port.self = self;
    port.chats = [...port.chats, chat(self, { name: "You" })];
    const url = await setupLink(id);
    const post = (fields: ReadonlyArray<readonly [string, string]>, cookie?: string) =>
      page(url, serverPort, {
        origin: "http://localhost",
        body: form(fields),
        ...(cookie === undefined ? {} : { cookie }),
      });
    const filled: ReadonlyArray<readonly [string, string]> = [
      ["name", "Orders"],
      ["url", endpoint],
      ["chats", "all"],
    ];

    const shown = await page(url, serverPort);
    expect(shown.body).toContain("+92 •••• 8877");
    expect(shown.body).not.toContain("923009998877");
    expect(shown.body).not.toContain('name="password"');
    // Without the PIN, a filled form saves nothing.
    expect((await post(filled)).status).toBe(403);
    expect((await call("wa_list_webhooks")).data["webhooks"]).toEqual([]);

    const asked = await post([
      ["pin_account", id],
      ["owner_check", "send_pin"],
    ]);
    expect(asked.status).toBe(200);
    expect(asked.body).toContain("PIN sent to your own chat");
    const [pinMessage] = port.sent as [SendRequest];
    expect(pinMessage.chatId).toBe(self);
    expect(pinMessage.text).toMatch(
      new RegExp(
        `^${SECURITY_PREFIX} PIN\n\n\\*\\d{3} \\d{3}\\*\n\nOpens the page that adds a webhook for Personal\\.`,
      ),
    );
    const pin = lastPin(port);
    expect(logs).not.toContain(pin);

    // WhatsApp shows the PIN in the owner's own chat; no client can read it there.
    port.messages.set(self, [
      { ...message(self, 1, pinMessage.text ?? ""), id: `true_${self}_SENT1`, fromMe: true },
      message(self, 2, "My own note"),
    ]);
    const read = await call("wa_read_messages", { account_id: id, chat_id: self });
    expect(read.text).toContain("My own note");
    expect(read.text).not.toContain(pin.slice(0, 3));
    expect((await call("wa_search_messages", { account_id: id, query: "PIN" })).text).not.toContain(
      pin.slice(0, 3),
    );
    expect(
      (
        await call("wa_forward_message", {
          account_id: id,
          message_id: `true_${self}_SENT1`,
          to_chat_id: "923001234567@c.us",
        })
      ).isError,
    ).toBe(true);

    const wrong = await post([["pin", pin === "000000" ? "111111" : "000000"]]);
    expect(wrong.status).toBe(403);
    expect(wrong.body).toContain("Wrong PIN. 4 attempts are left");

    const opened = await post([["pin", pin]]);
    expect(opened.status).toBe(200);
    expect(opened.body).toContain('name="url"');
    expect(port.changes).toContain(`delete:true_${self}_SENT1:true`);
    const cookie = cookieOf(opened);
    // The same link in another browser still opens nothing.
    expect((await post(filled)).status).toBe(403);

    const saved = await post(filled, cookie);
    expect(saved.status).toBe(200);
    expect(saved.body).toContain("Webhook added");
    expect((await page(url, serverPort)).status).toBe(404);

    await eventually(() => expect(port.sent).toHaveLength(2));
    const alert = port.sent[1]?.text ?? "";
    const host = new URL(endpoint).host;
    expect(port.sent[1]?.chatId).toBe(self);
    expect(alert).toMatch(new RegExp(`^${SECURITY_PREFIX} alert\n\n`));
    expect(alert).toContain(`Webhook added on *Personal*: "Orders" → host ${host}, chats: all.`);
    const disable = /http:\/\/localhost\/disable\/[\w-]{43}/.exec(alert)?.[0] ?? "";
    expect(disable).not.toBe("");

    // A link preview opens it with GET, which must turn nothing off.
    const preview = await page(disable, serverPort);
    expect(preview.status).toBe(200);
    expect(preview.body).toContain("Pause webhook");
    const listed = async () =>
      ((await call("wa_list_webhooks")).data["webhooks"] as Array<Record<string, unknown>>)[0];
    expect(await listed()).toMatchObject({ enabled: true });

    expect(
      (await page(disable, serverPort, { origin: "https://evil.example", body: "" })).status,
    ).toBe(403);
    const paused = await page(disable, serverPort, { origin: "http://localhost", body: "" });
    expect(paused.status).toBe(200);
    expect(paused.body).toContain("is paused");
    expect(await listed()).toMatchObject({ enabled: false });
    expect((await page(disable, serverPort, { origin: "http://localhost", body: "" })).status).toBe(
      404,
    );
  });

  it("locks the link after five wrong PINs, and saves nothing", async () => {
    const { id, port, serverPort } = await boot();
    const url = await setupLink(id);
    const post = (fields: ReadonlyArray<readonly [string, string]>) =>
      page(url, serverPort, { origin: "http://localhost", body: form(fields) });
    await post([
      ["pin_account", id],
      ["owner_check", "send_pin"],
    ]);
    const wrong = lastPin(port) === "000000" ? "111111" : "000000";

    const first = await post([["pin", wrong]]);
    expect(first.status).toBe(403);
    expect(first.body).toContain("4 attempts are left");
    for (let index = 0; index < 3; index += 1) {
      await post([["pin", wrong]]);
    }
    const locked = await post([["pin", wrong]]);
    expect(locked.body).toContain("This link is locked");
    expect((await page(url, serverPort)).status).toBe(404);
    expect((await call("wa_list_webhooks")).data["count"]).toBe(0);
  });

  it("says to connect an account first when no account can get a PIN", async () => {
    const { id, port, serverPort } = await boot();
    port.self = null;

    const gate = await page(await setupLink(id), serverPort);

    expect(gate.body).toContain("Connect an account first");
    expect(gate.body).not.toContain("Send PIN");
  });

  it("refuses a form from another site", async () => {
    const { id, serverPort } = await boot();

    const reply = await page(await setupLink(id), serverPort, {
      origin: "https://evil.example",
      body: form([["pin", "123456"]]),
    });

    expect(reply.status).toBe(403);
  });

  it.each([
    [[["url", "ftp://example.com"]], "must start with https://"],
    [[["name", " "]], "1 to 60 characters"],
    [[["headers", "Content-Type: text/plain"]], "sets the header Content-Type"],
    [[["secret", "short"]], "16 to 256 characters"],
    [[["other_chats", "not a chat"]], "is not a chat ID"],
  ] as const)("shows a problem with the form and keeps the input: %j", async (change, problem) => {
    const { id } = await boot();
    const values = new Map<string, string>([
      ["name", "Orders"],
      ["url", endpoint],
      ["chats", "all"],
    ]);
    for (const [key, value] of change) {
      values.set(key, value);
    }

    const reply = await submit(await setupLink(id), [...values]);

    expect(reply.status).toBe(400);
    expect(reply.body).toContain(problem);
    expect((await call("wa_list_webhooks")).data["count"]).toBe(0);
  });

  it("shows the page without chats for an account that is not connected", async () => {
    const { id, serverPort } = await boot();
    const url = await setupLink(id);
    const { cookie } = await open(url);
    await call("wa_disconnect_account", { account_id: id });

    const shown = await page(url, serverPort, { cookie });

    expect(shown.body).toContain("its chats cannot be listed");
  });

  it("refuses unknown accounts, webhooks and links", async () => {
    const { id, serverPort } = await boot();

    expect(
      (await call("wa_get_webhook_setup_link", { account_id: "acc_ffffffffffffffff" })).text,
    ).toContain("no account with this ID");
    expect(
      (
        await call("wa_get_webhook_setup_link", {
          account_id: id,
          webhook_id: "whk_0000000000000000",
        })
      ).text,
    ).toContain("no webhook with this ID");
    for (const name of ["wa_test_webhook", "wa_list_webhook_deliveries", "wa_set_webhook_chats"]) {
      expect((await call(name, { webhook_id: "whk_0000000000000000" })).isError).toBe(true);
    }
    expect((await page("http://localhost/webhooks/unknown", serverPort)).status).toBe(404);
    const url = await setupLink(id);
    expect((await page(url, serverPort, { method: "PUT" })).status).toBe(405);
  });

  it("refuses a form that is too large, and a link to a webhook deleted meanwhile", async () => {
    const { id, serverPort } = await boot();
    const tooLarge = await page(await setupLink(id), serverPort, {
      origin: "http://localhost",
      body: form([["other_chats", "x".repeat(140 * 1024)]]),
    });
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body).toContain("The form was too large.");

    const created = await submit(await setupLink(id), [
      ["name", "Orders"],
      ["url", endpoint],
      ["chats", "all"],
    ]);
    const webhookId = String(/whk_[0-9a-f]{16}/.exec(created.body)?.[0]);
    const editUrl = await setupLink(id, webhookId);
    await call("wa_delete_webhook", { webhook_id: webhookId });

    expect((await page(editUrl, serverPort)).status).toBe(404);
  });

  it("deletes the webhooks of an account that is removed", async () => {
    const { id } = await boot();
    await submit(await setupLink(id), [
      ["name", "Orders"],
      ["url", endpoint],
      ["chats", "all"],
    ]);

    const asked = await call("wa_remove_account", { account_id: id });
    const approved = await submit(String(asked.data["approval_url"]), [["decision", "approve"]]);
    expect(approved.body).toContain("Approved and done");

    expect((await call("wa_list_webhooks")).data["count"]).toBe(0);
  });
});
