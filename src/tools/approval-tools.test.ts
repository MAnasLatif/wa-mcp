import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionEvents } from "../accounts/session.js";
import type { WhatsAppPort } from "../accounts/whatsapp-port.js";
import { createLogger } from "../logging/logger.js";
import { type RunningServer, start } from "../startup.js";
import { chat, FakePort, fakeSessionFactory, message } from "../testing/fake-whatsapp.js";

const TOKEN = "test-token-".padEnd(64, "x");
const PASSWORD = "the owner's own password";
const MESSAGE = "false_1@c.us_1";

interface Reply {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

function page(
  url: string,
  port: number,
  options: { method?: string; form?: Record<string, string>; origin?: string; body?: string } = {},
): Promise<Reply> {
  const body =
    options.body ??
    (options.form === undefined ? undefined : new URLSearchParams(options.form).toString());
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: new URL(url).pathname,
        method: options.method ?? (body === undefined ? "GET" : "POST"),
        headers: {
          host: "localhost",
          ...(options.origin === undefined ? {} : { origin: options.origin }),
          ...(body === undefined
            ? {}
            : {
                "content-type": "application/x-www-form-urlencoded",
                "content-length": String(Buffer.byteLength(body)),
              }),
        },
      },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
        });
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }),
        );
      },
    );
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

describe("approval tools", () => {
  let server: RunningServer | undefined;
  let client: Client | undefined;
  let dataDirectory: string;
  let ports: Map<string, WhatsAppPort>;
  let events: SessionEvents[];

  async function boot(ownerPassword: string | null = PASSWORD): Promise<{
    id: string;
    port: FakePort;
    serverPort: number;
  }> {
    dataDirectory = await mkdtemp(join(tmpdir(), "wa-mcp-approve-"));
    ports = new Map();
    events = [];
    server = await start(
      {
        NODE_ENV: "development",
        PUBLIC_URL: "http://localhost",
        MCP_ACCESS_TOKEN: TOKEN,
        ...(ownerPassword === null ? {} : { OWNER_PASSWORD: ownerPassword }),
      },
      createLogger({ write: () => true }),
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
    // Without an own chat, owner pages ask for the owner password, which these tests type.
    port.self = null;
    port.chats = [chat("1@c.us", { name: "Ali" }), chat("2@c.us", { name: "Sara" })];
    port.messages.set("1@c.us", [message("1@c.us", 1, '<script>alert(1)</script> & "quotes"')]);
    port.numbers.set("923001234567", "923001234567@c.us");
    ports.set(id, port);
    await call("wa_connect_account", { account_id: id });
    events.at(-1)?.onReady();
    return { id, port, serverPort: server.port };
  }

  afterEach(async () => {
    await client?.close();
    await server?.stop();
    await rm(dataDirectory, { recursive: true, force: true });
    client = undefined;
    server = undefined;
  });

  async function call(name: string, args: Record<string, unknown>) {
    const result = await (client as Client).callTool({ name, arguments: args });
    const content = result.content as { text?: string }[];
    return {
      isError: result.isError === true,
      text: content.map((item) => item.text ?? "").join(""),
      data: result.structuredContent as Record<string, unknown>,
    };
  }

  it("deletes a message only after the owner approves with the password", async () => {
    const { id, port, serverPort } = await boot();

    const asked = await call("wa_delete_message", {
      account_id: id,
      message_id: MESSAGE,
      for_everyone: true,
    });
    expect(asked.data).toMatchObject({ status: "waiting_for_owner", human_only: true });
    expect(String(asked.data["next_step"])).toContain("Never open");
    expect(port.changes).toEqual([]);
    const url = String(asked.data["approval_url"]);
    expect(url).toMatch(/^http:\/\/localhost\/approve\/[\w-]{43}$/);

    const form = await page(url, serverPort);
    expect(form.status).toBe(200);
    expect(form.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;");
    expect(form.body).not.toContain("<script>alert");
    expect(form.body).toContain("Everyone in the chat");
    expect(form.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(form.headers["x-frame-options"]).toBe("DENY");

    const wrong = await page(url, serverPort, { form: { password: "guess", decision: "approve" } });
    expect(wrong.status).toBe(403);
    expect(wrong.body).toContain("4 attempts are left");
    expect(port.changes).toEqual([]);

    const right = await page(url, serverPort, {
      form: { password: PASSWORD, decision: "approve" },
    });
    expect(right.status).toBe(200);
    expect(right.body).toContain("Approved and done.");
    expect(port.changes).toEqual([`delete:${MESSAGE}:true`]);

    const status = await call("wa_get_approval", { approval_id: asked.data["approval_id"] });
    expect(status.data).toMatchObject({ state: "done", result: { status: "deleted" } });

    expect((await page(url, serverPort)).body).toContain("Approved and done.");
    await page(url, serverPort, { form: { password: PASSWORD, decision: "approve" } });
    expect(port.changes).toHaveLength(1);
  });

  it("approves with a PIN from the owner's own chat when an account can get one", async () => {
    const { id, port, serverPort } = await boot();
    port.self = "923009998877@c.us";
    const asked = await call("wa_delete_message", {
      account_id: id,
      message_id: MESSAGE,
      for_everyone: true,
    });
    const url = String(asked.data["approval_url"]);

    const shown = await page(url, serverPort);
    expect(shown.body).toContain("+92 •••• 8877");
    expect(shown.body).not.toContain('name="password"');

    const sent = await page(url, serverPort, {
      form: { pin_account: id, owner_check: "send_pin" },
    });
    expect(sent.body).toContain("A PIN is on its way");
    const text = port.sent[0]?.text ?? "";
    expect(port.sent[0]?.chatId).toBe("923009998877@c.us");
    expect(text).toContain('to approve "');
    expect(text).toContain("on Personal");
    const pin = /PIN \*(\d{6})\*/.exec(text)?.[1] ?? "";

    const withPassword = await page(url, serverPort, {
      form: { password: PASSWORD, decision: "approve" },
    });
    expect(withPassword.status).toBe(400);
    const wrong = await page(url, serverPort, {
      form: { pin: pin === "000000" ? "111111" : "000000", decision: "approve" },
    });
    expect(wrong.body).toContain("Wrong PIN. 4 attempts are left");
    expect(port.changes).toEqual([]);

    const right = await page(url, serverPort, { form: { pin, decision: "approve" } });
    expect(right.body).toContain("Approved and done.");
    // The PIN message is deleted for everyone once the PIN is used, before the action runs.
    expect(port.changes).toEqual([
      "delete:true_923009998877@c.us_SENT1:true",
      `delete:${MESSAGE}:true`,
    ]);
  });

  it("says how long to wait after too many wrong passwords, and does nothing meanwhile", async () => {
    const { id, port, serverPort } = await boot();
    const ask = async () =>
      String(
        (await call("wa_delete_message", { account_id: id, message_id: MESSAGE })).data[
          "approval_url"
        ],
      );
    const first = await ask();
    for (let index = 0; index < 4; index += 1) {
      await page(first, serverPort, { form: { password: "guess", decision: "approve" } });
    }
    const second = await ask();
    await page(second, serverPort, { form: { password: "guess", decision: "approve" } });

    const right = await page(second, serverPort, {
      form: { password: PASSWORD, decision: "approve" },
    });
    expect(right.status).toBe(429);
    expect(right.body).toContain("accepted again at");
    expect(port.changes).toEqual([]);
  });

  it("does nothing when the owner declines", async () => {
    const { id, port, serverPort } = await boot();
    const asked = await call("wa_delete_message", { account_id: id, message_id: MESSAGE });

    const declined = await page(String(asked.data["approval_url"]), serverPort, {
      form: { decision: "decline" },
    });

    expect(declined.body).toContain("Declined.");
    expect(port.changes).toEqual([]);
    expect(
      (await call("wa_get_approval", { approval_id: asked.data["approval_id"] })).data,
    ).toMatchObject({
      state: "declined",
    });
  });

  it("refuses a form from another site, another method and a large body", async () => {
    const { id, port, serverPort } = await boot();
    const asked = await call("wa_delete_message", { account_id: id, message_id: MESSAGE });
    const url = String(asked.data["approval_url"]);

    expect(
      (
        await page(url, serverPort, {
          form: { password: PASSWORD, decision: "approve" },
          origin: "https://evil.example",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await page(url, serverPort, {
          form: { password: PASSWORD, decision: "approve" },
          origin: "null",
        })
      ).status,
    ).toBe(403);
    expect((await page(url, serverPort, { method: "PUT" })).status).toBe(405);
    expect((await page(url, serverPort, { body: `password=${"x".repeat(5000)}` })).status).toBe(
      413,
    );
    expect((await page(`http://localhost/approve/${"x".repeat(43)}`, serverPort)).status).toBe(404);
    expect(port.changes).toEqual([]);
  });

  it("sends to a new number after approval, once", async () => {
    const { id, port, serverPort } = await boot();

    const asked = await call("wa_send_to_new_chat", {
      account_id: id,
      phone_number: "+92 300 1234567",
      text: "Hello, this is Anas",
    });
    const form = await page(String(asked.data["approval_url"]), serverPort);
    expect(form.body).toContain("+923001234567");
    expect(form.body).toContain("Hello, this is Anas");

    await page(String(asked.data["approval_url"]), serverPort, {
      form: { password: PASSWORD, decision: "approve" },
    });
    expect(port.sent).toEqual([{ chatId: "923001234567@c.us", text: "Hello, this is Anas" }]);
    expect(
      (await call("wa_get_approval", { approval_id: asked.data["approval_id"] })).data,
    ).toMatchObject({
      result: { status: "sent", chat_id: "923001234567@c.us" },
    });
  });

  it("lets the client keep writing after an approved first message, without a new approval", async () => {
    const { id, port, serverPort } = await boot();
    const asked = await call("wa_send_to_new_chat", {
      account_id: id,
      phone_number: "+92 300 1234567",
      text: "Hello, this is Anas",
    });
    await page(String(asked.data["approval_url"]), serverPort, {
      form: { password: PASSWORD, decision: "approve" },
    });

    // The fake chat list does not grow, so only the approval lets this through.
    const next = await call("wa_send_message", {
      account_id: id,
      chat_id: "923001234567@c.us",
      text: "Are you free tomorrow?",
    });

    expect(next.isError).toBe(false);
    expect(next.data).toMatchObject({ status: "sent", chat: { name: "+923001234567" } });
    expect(port.sent).toHaveLength(2);
  });

  it("approves contacts ahead of time without sending, and takes an approval back", async () => {
    const { id, port, serverPort } = await boot();
    port.numbers.set("923001112222", "923001112222@c.us");
    const target = { account_id: id, chat_id: "923001234567@c.us", text: "Hello" };
    expect((await call("wa_send_message", target)).text).toContain("wa_approve_contacts");

    const asked = await call("wa_approve_contacts", {
      account_id: id,
      phone_numbers: ["+92 300 1234567", "+92 300 1112222", "923001234567"],
    });
    expect(asked.data).toMatchObject({ status: "waiting_for_owner" });
    const form = await page(String(asked.data["approval_url"]), serverPort);
    expect(form.body).toContain("Allow messages to 2 new contacts");
    expect(form.body).toContain("+923001234567\n+923001112222");
    expect((await call("wa_send_message", target)).isError).toBe(true);
    expect(port.sent).toEqual([]);

    await page(String(asked.data["approval_url"]), serverPort, {
      form: { password: PASSWORD, decision: "approve" },
    });
    expect(port.sent).toEqual([]);
    expect((await call("wa_list_approved_contacts", { account_id: id })).data).toMatchObject({
      contacts: [
        { chat_id: "923001234567@c.us", phone: "+923001234567" },
        { chat_id: "923001112222@c.us", phone: "+923001112222" },
      ],
    });
    expect((await call("wa_send_message", target)).data).toMatchObject({ status: "sent" });
    expect((await call("wa_send_message", { ...target, text: "Again" })).isError).toBe(false);

    const removed = await call("wa_remove_approved_contact", {
      account_id: id,
      contact_id: "923001234567@c.us",
    });
    expect(removed.data).toMatchObject({ status: "removed" });
    expect((await call("wa_send_message", { ...target, text: "Third" })).isError).toBe(true);
    expect(
      (
        await call("wa_remove_approved_contact", {
          account_id: id,
          contact_id: "923001234567@c.us",
        })
      ).isError,
    ).toBe(true);
  });

  it("names the numbers without WhatsApp, and approves nothing", async () => {
    const { id } = await boot();

    const result = await call("wa_approve_contacts", {
      account_id: id,
      phone_numbers: ["+92 300 1234567", "+1 555 0100"],
    });

    expect(result).toMatchObject({ isError: true });
    expect(result.text).toContain("+15550100");
    expect((await call("wa_list_approved_contacts", { account_id: id })).data).toEqual({
      contacts: [],
    });
  });

  it("refuses a number without WhatsApp", async () => {
    const { id } = await boot();

    const result = await call("wa_send_to_new_chat", {
      account_id: id,
      phone_number: "+1 555 0100",
      text: "Hi",
    });

    expect(result).toMatchObject({ isError: true, text: "This number does not use WhatsApp." });
  });

  it("sends to several existing chats after approval, and reports each", async () => {
    const { id, port, serverPort } = await boot();
    port.nextSend = "ok";

    const asked = await call("wa_send_to_many", {
      account_id: id,
      chat_ids: ["1@c.us", "2@c.us"],
      text: "Meeting at 5",
    });
    const form = await page(String(asked.data["approval_url"]), serverPort);
    expect(form.body).toContain("Ali (1@c.us)\nSara (2@c.us)");

    await page(String(asked.data["approval_url"]), serverPort, {
      form: { password: PASSWORD, decision: "approve" },
    });
    expect(port.sent.map((sent) => sent.chatId)).toEqual(["1@c.us", "2@c.us"]);
    const status = await call("wa_get_approval", { approval_id: asked.data["approval_id"] });
    expect(status.data["result"]).toEqual({
      results: [
        { chat_id: "1@c.us", status: "sent", message_id: "true_1@c.us_SENT1" },
        { chat_id: "2@c.us", status: "sent", message_id: "true_2@c.us_SENT2" },
      ],
    });
  });

  it("reports an unknown result for one chat, and still tries the others", async () => {
    const { id, port, serverPort } = await boot();
    port.nextSend = "unknown";

    const asked = await call("wa_send_to_many", {
      account_id: id,
      chat_ids: ["1@c.us", "2@c.us"],
      text: "Hi",
    });
    await page(String(asked.data["approval_url"]), serverPort, {
      form: { password: PASSWORD, decision: "approve" },
    });

    const status = await call("wa_get_approval", { approval_id: asked.data["approval_id"] });
    expect(status.data["result"]).toMatchObject({
      results: [
        { chat_id: "1@c.us", status: "unknown" },
        { chat_id: "2@c.us", status: "sent" },
      ],
    });
  });

  it("asks only for existing chats, each once", async () => {
    const { id } = await boot();

    expect(
      (
        await call("wa_send_to_many", {
          account_id: id,
          chat_ids: ["1@c.us", "9@c.us"],
          text: "Hi",
        })
      ).text,
    ).toContain("new recipient");
    expect(
      (
        await call("wa_send_to_many", {
          account_id: id,
          chat_ids: ["1@c.us", "1@c.us"],
          text: "Hi",
        })
      ).isError,
    ).toBe(true);
    expect(
      (await call("wa_send_to_many", { account_id: id, chat_ids: ["1@c.us"], text: "Hi" })).isError,
    ).toBe(true);
  });

  it("removes an account only after the owner approves", async () => {
    const { id, serverPort } = await boot();

    const asked = await call("wa_remove_account", { account_id: id });
    const form = await page(String(asked.data["approval_url"]), serverPort);
    expect(form.body).toContain("signed out of WhatsApp");
    expect((await call("wa_list_accounts", {})).data["accounts"]).toHaveLength(1);

    await page(String(asked.data["approval_url"]), serverPort, {
      form: { password: PASSWORD, decision: "approve" },
    });

    expect((await call("wa_list_accounts", {})).data["accounts"]).toEqual([]);
    expect(
      (await call("wa_get_approval", { approval_id: asked.data["approval_id"] })).data,
    ).toMatchObject({
      result: { status: "removed", account_id: id },
    });
    expect((await call("wa_remove_account", { account_id: id })).text).toContain("no account");
  });

  it("explains an unknown approval", async () => {
    await boot();

    expect((await call("wa_get_approval", { approval_id: "apr_0000000000000000" })).text).toContain(
      "no approval with this ID",
    );
  });

  it("refuses approvals without an owner password", async () => {
    const { id, serverPort } = await boot(null);

    const result = await call("wa_delete_message", { account_id: id, message_id: MESSAGE });

    expect(result).toMatchObject({
      isError: true,
      text: expect.stringContaining("OWNER_PASSWORD"),
    });
    expect((await page(`http://localhost/approve/${"x".repeat(43)}`, serverPort)).status).toBe(503);
  });
});
