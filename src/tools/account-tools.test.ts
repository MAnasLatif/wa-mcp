import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionEvents } from "../accounts/session.js";
import { createLogger } from "../logging/logger.js";
import { type RunningServer, start } from "../startup.js";
import { fakeSession } from "../testing/fake-whatsapp.js";

const TOKEN = "test-token-".padEnd(64, "x");
const QR_CODE = `2@${"abcDEF123".repeat(15)},key-one==,key-two==,key-three==,1`;

interface Content {
  readonly type: string;
  readonly text?: string;
  readonly data?: string;
  readonly mimeType?: string;
}

describe("account tools", () => {
  let server: RunningServer;
  let client: Client;
  let sessions: SessionEvents[];
  let createError: Error | undefined;
  let logs: string;
  let dataDirectory: string;

  beforeEach(async () => {
    dataDirectory = await mkdtemp(join(tmpdir(), "wa-mcp-tools-"));
    sessions = [];
    createError = undefined;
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
        dataDirectory,
        // Another program on a loopback address with the same port would get the requests.
        host: "127.0.0.1",
        createSession: (_accountId, events) => {
          if (createError) {
            throw createError;
          }
          sessions.push(events);
          return fakeSession();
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

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Content[];
    return {
      isError: result.isError === true,
      text: content.map((item) => item.text ?? "").join(""),
      image: content.find((item) => item.type === "image"),
      data: result.structuredContent as Record<string, unknown> | undefined,
    };
  }

  async function add(name = "Personal"): Promise<string> {
    return String((await call("wa_add_account", { name })).data?.["id"]);
  }

  it("marks what each tool does, so that clients can ask for approval", async () => {
    const { tools } = await client.listTools();

    const hints = tools.map(({ name, annotations }) => [
      name,
      annotations?.readOnlyHint,
      annotations?.destructiveHint ?? false,
    ]);
    expect(hints).toEqual([
      ["wa_list_accounts", true, false],
      ["wa_add_account", false, false],
      ["wa_rename_account", false, false],
      ["wa_connect_account", false, false],
      ["wa_get_sign_in_code", true, false],
      ["wa_request_pairing_code", false, false],
      ["wa_disconnect_account", false, false],
      ["wa_set_default_account", false, false],
      ["wa_list_clients", true, false],
      ["wa_revoke_client", false, true],
      ["wa_list_chats", true, false],
      ["wa_get_chat", true, false],
      ["wa_read_messages", true, false],
      ["wa_search_messages", true, false],
      ["wa_list_contacts", true, false],
      ["wa_get_contact", true, false],
      ["wa_find_number", true, false],
      ["wa_get_media", true, false],
      ["wa_get_message_details", true, false],
      ["wa_get_profile_picture", true, false],
      ["wa_get_pinned_messages", true, false],
      ["wa_list_status_updates", true, false],
      ["wa_list_labels", true, false],
      ["wa_list_blocked_contacts", true, false],
      ["wa_get_common_groups", true, false],
      ["wa_send_message", false, false],
      ["wa_send_file", false, false],
      ["wa_react_to_message", false, false],
      ["wa_edit_message", false, true],
      ["wa_forward_message", false, false],
      ["wa_star_message", false, false],
      ["wa_update_chat", false, false],
      ["wa_send_poll", false, false],
      ["wa_send_location", false, false],
      ["wa_send_contact_card", false, false],
      ["wa_vote_poll", false, false],
      ["wa_send_event", false, false],
      ["wa_respond_to_event", false, false],
      ["wa_pin_message", false, false],
      ["wa_set_chat_labels", false, false],
      ["wa_delete_message", false, true],
      ["wa_send_to_new_chat", false, false],
      ["wa_approve_contacts", false, false],
      ["wa_list_approved_contacts", true, false],
      ["wa_remove_approved_contact", false, false],
      ["wa_send_to_many", false, false],
      ["wa_remove_account", false, true],
      ["wa_get_approval", true, false],
      ["wa_get_group_invite", true, false],
      ["wa_get_invite_info", true, false],
      ["wa_get_membership_requests", true, false],
      ["wa_update_group", false, false],
      ["wa_set_profile_picture", false, false],
      ["wa_join_group", false, false],
      ["wa_manage_group_members", false, true],
      ["wa_leave_group", false, true],
      ["wa_create_group", false, false],
      ["wa_block_contact", false, true],
      ["wa_update_my_profile", false, false],
      ["wa_save_contact", false, true],
      ["wa_list_channels", true, false],
      ["wa_get_channel_by_invite", true, false],
      ["wa_get_customer_note", true, false],
      ["wa_set_customer_note", false, false],
      ["wa_follow_channel", false, false],
      ["wa_create_channel", false, false],
      ["wa_update_channel", false, false],
      ["wa_manage_channel", false, true],
      ["wa_post_status", false, false],
      ["wa_post_to_channel", false, false],
      ["wa_delete_status", false, true],
      ["wa_delete_chat", false, true],
      ["wa_get_webhook_setup_link", true, false],
      ["wa_list_webhooks", true, false],
      ["wa_list_webhook_deliveries", true, false],
      ["wa_set_webhook_chats", false, false],
      ["wa_test_webhook", false, false],
      ["wa_set_webhook_enabled", false, false],
      ["wa_delete_webhook", false, true],
    ]);
  });

  it("names the account in every send and change, and lets only reading leave it out", async () => {
    const { tools } = await client.listTools();

    const withoutAccount = [
      "wa_list_accounts",
      "wa_add_account",
      "wa_get_approval",
      "wa_set_default_account",
      "wa_list_clients",
      "wa_revoke_client",
      // Webhook tools need the manage permission, which covers every account.
      "wa_list_webhooks",
      "wa_list_webhook_deliveries",
      "wa_set_webhook_chats",
      "wa_test_webhook",
      "wa_set_webhook_enabled",
      "wa_delete_webhook",
    ];
    // Tools for managing that only read still name their account, without a default.
    const named = ["wa_get_sign_in_code", "wa_get_webhook_setup_link"];
    const acting = tools.filter(({ name }) => !withoutAccount.includes(name));
    expect(acting).toHaveLength(67);
    for (const { name, inputSchema, annotations } of acting) {
      expect(inputSchema.properties).toHaveProperty("account_id");
      // Only reading may fall back to the client's default account. A sign-in code is not reading.
      const mayOmit = annotations?.readOnlyHint === true && !named.includes(name);
      expect([name, (inputSchema.required ?? []).includes("account_id")]).toEqual([name, !mayOmit]);
    }
  });

  it("adds, lists, connects and disconnects an account", async () => {
    const id = await add();

    expect((await call("wa_list_accounts")).data).toEqual({
      accounts: [{ id, name: "Personal", status: "disconnected" }],
      default_account_id: null,
    });
    expect((await call("wa_connect_account", { account_id: id })).data?.["status"]).toBe(
      "starting",
    );
    sessions[0]?.onReady();
    expect((await call("wa_get_sign_in_code", { account_id: id })).text).toContain("connected");
    expect((await call("wa_disconnect_account", { account_id: id })).data?.["status"]).toBe(
      "disconnected",
    );
  });

  it("gives a link to the sign-in page, and never the QR code itself", async () => {
    const id = await add();
    await call("wa_connect_account", { account_id: id });
    sessions[0]?.onQrCode(QR_CODE);

    const { image, text } = await call("wa_get_sign_in_code", { account_id: id });

    expect(image).toBeUndefined();
    expect(text).toMatch(/http:\/\/localhost\/sign-in\/[A-Za-z0-9_-]{43}/);
    expect(text).toContain("says when the scan is complete");
    expect(text).toContain("Never open an approval, webhook or sign-in link yourself");
    expect(text).not.toContain(QR_CODE.slice(0, 20));
    expect(logs).not.toContain(QR_CODE.slice(0, 20));
  });

  it("says when the code was scanned and the account is signing in", async () => {
    const id = await add();
    await call("wa_connect_account", { account_id: id });
    sessions[0]?.onQrCode(QR_CODE);
    sessions[0]?.onSigningIn();

    const { text } = await call("wa_get_sign_in_code", { account_id: id });

    expect(text).toContain("The code was scanned");
  });

  it("says how old the code is, and what to do when no new one arrives", async () => {
    const id = await add();
    await call("wa_connect_account", { account_id: id });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
      sessions[0]?.onQrCode(QR_CODE);

      const fresh = await call("wa_get_sign_in_code", { account_id: id });
      expect(fresh.text).toContain("arrived 0 seconds ago");
      expect(fresh.text).toContain("wa_list_accounts until the account is connected");
      expect(fresh.image).toBeUndefined();

      vi.setSystemTime(new Date("2026-12-01T10:01:30Z"));
      const stale = await call("wa_get_sign_in_code", { account_id: id });
      expect(stale.text).toContain("No new code has arrived for 90 seconds");
      expect(stale.text).toContain("wa_disconnect_account and then wa_connect_account");
    } finally {
      vi.useRealTimers();
    }
  });

  it("explains every end of a connection, and what to do next", async () => {
    for (const reason of [
      "signed_out",
      "sign_in_expired",
      "conflict",
      "connection_lost",
    ] as const) {
      const id = await add(reason);
      await call("wa_connect_account", { account_id: id });
      sessions.at(-1)?.onClosed(reason);
      await vi.waitFor(async () =>
        expect((await call("wa_get_sign_in_code", { account_id: id })).text).toMatch(/again/),
      );
    }
  });

  it("renames an account", async () => {
    const id = await add();

    expect((await call("wa_rename_account", { account_id: id, name: "Home" })).data).toMatchObject({
      id,
      name: "Home",
    });
    expect((await call("wa_rename_account", { account_id: id, name: "" })).isError).toBe(true);
  });

  it("says that an account must be connected before it has a code", async () => {
    const id = await add();

    expect((await call("wa_get_sign_in_code", { account_id: id })).text).toContain("Connect it");
  });

  it.each(["wa_connect_account", "wa_get_sign_in_code", "wa_disconnect_account"])(
    "%s explains an unknown account",
    async (tool) => {
      const result = await call(tool, { account_id: "acc_unknown" });

      expect(result.isError).toBe(true);
      expect(result.text).toContain("List the accounts");
    },
  );

  it.each([
    ["wa_add_account", {}],
    ["wa_add_account", { name: "" }],
    ["wa_add_account", { name: "x".repeat(201) }],
    ["wa_add_account", { name: "Personal", extra: true }],
    ["wa_connect_account", {}],
    ["wa_connect_account", { account_id: 1 }],
    ["wa_connect_account", { account_id: "x".repeat(65) }],
  ])("%s rejects %j", async (tool, args) => {
    expect((await call(tool, args)).isError).toBe(true);
  });

  it("hides the detail of an unexpected failure", async () => {
    const id = await add();
    createError = new Error("private detail");

    const result = await call("wa_connect_account", { account_id: id });

    expect(result).toMatchObject({ isError: true, text: expect.stringContaining("failed") });
    expect(result.text + logs).not.toContain("private detail");
    expect(logs).toContain("tool.failed");
  });

  it("never logs a name", async () => {
    await add("Very private name");
    await call("wa_list_accounts");

    expect(logs).not.toContain("private");
  });
});
