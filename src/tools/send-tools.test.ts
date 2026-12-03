import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionEvents } from "../accounts/session.js";
import type { WhatsAppPort } from "../accounts/whatsapp-port.js";
import { createLogger } from "../logging/logger.js";
import { type RunningServer, start } from "../startup.js";
import { chat, FakePort, fakeSessionFactory } from "../testing/fake-whatsapp.js";
import { MAX_FILE_BYTES } from "./send-tools.js";

const TOKEN = "test-token-".padEnd(64, "x");
const MESSAGE = "false_1@c.us_ABC";

describe("send tools", () => {
  let server: RunningServer;
  let client: Client;
  let dataDirectory: string;
  let ports: Map<string, WhatsAppPort>;
  let events: SessionEvents[];
  let logs: string;

  beforeEach(async () => {
    dataDirectory = await mkdtemp(join(tmpdir(), "wa-mcp-send-"));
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
    port.chats = [chat("1@c.us", { name: "Ali" }), chat("120@g.us", { name: "Family" })];
    ports.set(id, port);
    await client.callTool({ name: "wa_connect_account", arguments: { account_id: id } });
    events.at(-1)?.onReady();
    return { id, port };
  }

  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as { text?: string }[];
    return {
      isError: result.isError === true,
      text: content.map((item) => item.text ?? "").join(""),
      data: result.structuredContent as Record<string, unknown>,
    };
  }

  it("sends a message to an existing chat, as a reply, exactly as given", async () => {
    const { id, port } = await connected();
    const text = "Salam! 😀\nLine two";

    const result = await call("wa_send_message", {
      account_id: id,
      chat_id: "1@c.us",
      text,
      reply_to_message_id: MESSAGE,
    });

    expect(result.data).toMatchObject({
      status: "sent",
      message_id: "true_1@c.us_SENT1",
      chat: { id: "1@c.us", name: "Ali" },
    });
    expect(port.sent).toEqual([{ chatId: "1@c.us", text, replyTo: MESSAGE }]);
    expect(logs).not.toContain("Salam");
  });

  it("tags the given contacts, also in a reply", async () => {
    const { id, port } = await connected();

    await call("wa_send_message", {
      account_id: id,
      chat_id: "120@g.us",
      text: "@923001234567 test",
      reply_to_message_id: MESSAGE,
      mentions: ["923001234567@c.us"],
    });

    expect(port.sent).toEqual([
      {
        chatId: "120@g.us",
        text: "@923001234567 test",
        replyTo: MESSAGE,
        mentions: ["923001234567@c.us"],
      },
    ]);
  });

  it("refuses a mention that is not a contact ID", async () => {
    const { id, port } = await connected();

    const result = await call("wa_send_message", {
      account_id: id,
      chat_id: "120@g.us",
      text: "@923001234567 test",
      mentions: ["923001234567"],
    });

    expect(result.isError).toBe(true);
    expect(port.sent).toEqual([]);
  });

  it("tags members named in a group message without mentions, and only members", async () => {
    const { id, port } = await connected();
    port.chats = [
      chat("120@g.us", {
        name: "Family",
        group: {
          description: "",
          createdAt: null,
          members: [
            { id: "923001234567@c.us", isAdmin: false, isOwner: false },
            { id: "923007654321@c.us", isAdmin: true, isOwner: false },
          ],
        },
      }),
    ];

    await call("wa_send_message", {
      account_id: id,
      chat_id: "120@g.us",
      text: "@923001234567 and @923111111111, mail me at a@923007654321.com",
    });

    expect(port.sent[0]?.mentions).toEqual(["923001234567@c.us"]);
  });

  it("sends plain text when no tag can be built", async () => {
    const { id, port } = await connected();

    await call("wa_send_message", { account_id: id, chat_id: "1@c.us", text: "@923001234567" });
    await call("wa_send_message", { account_id: id, chat_id: "120@g.us", text: "@923001234567" });

    expect(port.sent.map((request) => "mentions" in request)).toEqual([false, false]);
  });

  it("still sends when the group members cannot be read", async () => {
    const { id, port } = await connected();
    port.getChat = async () => {
      throw new Error("Evaluation failed");
    };

    const result = await call("wa_send_message", {
      account_id: id,
      chat_id: "120@g.us",
      text: "@923001234567 hi",
    });

    expect(result.data).toMatchObject({ status: "sent" });
    expect(port.sent[0]).not.toHaveProperty("mentions");
    expect(logs).toContain("send.mentions_unknown");
  });

  it("treats the same text with other mentions as a new message", async () => {
    const { id, port } = await connected();
    const message = { account_id: id, chat_id: "120@g.us", text: "@923001234567 hi" };

    await call("wa_send_message", { ...message, mentions: ["923001234567@c.us"] });
    const untagged = await call("wa_send_message", message);
    const repeated = await call("wa_send_message", { ...message, mentions: ["923001234567@c.us"] });

    expect(untagged.data).toMatchObject({ status: "sent" });
    expect(repeated).toMatchObject({
      isError: true,
      text: expect.stringContaining("already sent"),
    });
    expect(port.sent).toHaveLength(2);
  });

  it("sends to a group, which is one chat", async () => {
    const { id, port } = await connected();

    await call("wa_send_message", { account_id: id, chat_id: "120@g.us", text: "Hi all" });

    expect(port.sent).toHaveLength(1);
  });

  it("sends to the account's own chat, which reaches nobody else", async () => {
    const { id, port } = await connected();

    const result = await call("wa_send_message", {
      account_id: id,
      chat_id: "999@c.us",
      text: "Note",
    });

    expect(result.data).toMatchObject({ status: "sent", chat: { id: "999@c.us", name: "You" } });
    expect(port.sent).toHaveLength(1);
  });

  it("refuses a new recipient, because that needs approval", async () => {
    const { id, port } = await connected();

    const result = await call("wa_send_message", { account_id: id, chat_id: "9@c.us", text: "Hi" });

    expect(result).toMatchObject({ isError: true, text: expect.stringContaining("new recipient") });
    expect(port.sent).toEqual([]);
  });

  it("refuses the same message twice, unless it is meant", async () => {
    const { id, port } = await connected();
    const message = { account_id: id, chat_id: "1@c.us", text: "Pay the rent" };

    await call("wa_send_message", message);
    const repeated = await call("wa_send_message", message);
    expect(repeated).toMatchObject({
      isError: true,
      text: expect.stringContaining("already sent"),
    });

    await call("wa_send_message", { ...message, allow_repeat: true });
    await call("wa_send_message", { ...message, text: "Pay the rent today" });
    expect(port.sent).toHaveLength(3);
  });

  it.each(["unknown", "error"] as const)(
    "reports a send that ends with %s as unknown, and never repeats it by itself",
    async (outcome) => {
      const { id, port } = await connected();
      port.nextSend = outcome;
      const message = { account_id: id, chat_id: "1@c.us", text: "Are you coming?" };

      const first = await call("wa_send_message", message);
      expect(first).toMatchObject({
        isError: true,
        text: expect.stringContaining("may or may not"),
      });
      expect(port.sent).toHaveLength(1);

      const again = await call("wa_send_message", message);
      expect(again.text).toContain("Read the chat first");
      expect(port.sent).toHaveLength(1);
    },
  );

  it("sends a file with its caption and how to show it", async () => {
    const { id, port } = await connected();
    const bytes = Buffer.from("%PDF-1.4 test");

    const result = await call("wa_send_file", {
      account_id: id,
      chat_id: "1@c.us",
      file_base64: bytes.toString("base64"),
      mime_type: "application/pdf",
      file_name: "../Invoice‮.pdf",
      caption: "The invoice",
      send_as: "document",
    });

    expect(result.data).toMatchObject({ status: "sent", size: bytes.length });
    expect(port.sent[0]).toEqual({
      chatId: "1@c.us",
      text: "The invoice",
      file: {
        data: bytes,
        mimeType: "application/pdf",
        fileName: "Invoice.pdf",
        sendAs: "document",
      },
    });
  });

  it("sends a file without a name or caption, and refuses the same file twice", async () => {
    const { id, port } = await connected();
    const file = {
      account_id: id,
      chat_id: "1@c.us",
      file_base64: Buffer.from("image").toString("base64"),
      mime_type: "image/png",
    };

    await call("wa_send_file", file);
    expect(port.sent[0]?.file).toMatchObject({ fileName: null, sendAs: "auto" });
    expect(port.sent[0]).not.toHaveProperty("text");
    expect((await call("wa_send_file", file)).isError).toBe(true);
  });

  it.each([
    ["broken base64", { file_base64: "abc$", mime_type: "image/png" }],
    ["an empty file", { file_base64: "", mime_type: "image/png" }],
    ["a type that is not a MIME type", { file_base64: "aGk=", mime_type: "png" }],
    [
      "a file over 16 MB",
      {
        file_base64: Buffer.alloc(MAX_FILE_BYTES + 3).toString("base64"),
        mime_type: "image/png",
      },
    ],
  ])("refuses %s", async (_case, file) => {
    const { id, port } = await connected();

    expect(
      (await call("wa_send_file", { account_id: id, chat_id: "1@c.us", ...file })).isError,
    ).toBe(true);
    expect(port.sent).toEqual([]);
  });

  it("reacts, removes a reaction, edits and stars", async () => {
    const { id, port } = await connected();

    expect(
      (await call("wa_react_to_message", { account_id: id, message_id: MESSAGE, emoji: "👍" }))
        .data,
    ).toEqual({ status: "reacted" });
    expect(
      (await call("wa_react_to_message", { account_id: id, message_id: MESSAGE, emoji: "" })).data,
    ).toEqual({ status: "removed" });
    expect(
      (await call("wa_edit_message", { account_id: id, message_id: MESSAGE, text: "Fixed" })).data,
    ).toEqual({ status: "edited" });
    expect(
      (await call("wa_star_message", { account_id: id, message_id: MESSAGE, starred: true })).data,
    ).toEqual({ status: "starred" });
    expect(
      (await call("wa_star_message", { account_id: id, message_id: MESSAGE, starred: false })).data,
    ).toEqual({ status: "unstarred" });
    expect(port.changes).toEqual([
      `react:${MESSAGE}:👍`,
      `react:${MESSAGE}:`,
      `edit:${MESSAGE}:Fixed`,
      `star:${MESSAGE}:true`,
      `star:${MESSAGE}:false`,
    ]);
  });

  it("forwards to an existing chat only", async () => {
    const { id, port } = await connected();

    expect(
      (
        await call("wa_forward_message", {
          account_id: id,
          message_id: MESSAGE,
          to_chat_id: "120@g.us",
        })
      ).data,
    ).toEqual({ status: "forwarded", chat: { id: "120@g.us", name: "Family" } });
    expect(
      (
        await call("wa_forward_message", {
          account_id: id,
          message_id: MESSAGE,
          to_chat_id: "9@c.us",
        })
      ).isError,
    ).toBe(true);
    expect(port.changes).toEqual([`forward:${MESSAGE}:120@g.us`]);
  });

  it("explains a message that does not exist", async () => {
    const { id } = await connected();

    const result = await call("wa_react_to_message", {
      account_id: id,
      message_id: "false_1@c.us_missing",
      emoji: "👍",
    });

    expect(result).toMatchObject({ isError: true, text: expect.stringContaining("no message") });
  });

  it("changes a chat, and needs at least one change", async () => {
    const { id } = await connected();

    const changed = await call("wa_update_chat", {
      account_id: id,
      chat_id: "1@c.us",
      archived: true,
      pinned: true,
      muted: true,
      read: false,
    });
    expect(changed.data).toMatchObject({
      status: "changed",
      chat: { archived: true, pinned: true, muted: true, unreadCount: 1 },
    });
    expect(
      (await call("wa_update_chat", { account_id: id, chat_id: "1@c.us", read: true })).data,
    ).toMatchObject({ chat: { unreadCount: 0 } });
    expect((await call("wa_update_chat", { account_id: id, chat_id: "1@c.us" })).text).toContain(
      "at least one change",
    );
  });

  it("needs a connected account", async () => {
    const added = await call("wa_add_account", { name: "Work" });

    const result = await call("wa_send_message", {
      account_id: added.data["id"],
      chat_id: "1@c.us",
      text: "Hi",
    });

    expect(result).toMatchObject({ isError: true, text: expect.stringContaining("not connected") });
  });
});
