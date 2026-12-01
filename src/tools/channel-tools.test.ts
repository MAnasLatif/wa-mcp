import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chat } from "../testing/fake-whatsapp.js";
import { type Harness, startHarness } from "../testing/tool-harness.js";

const PASSWORD = "the owner's own password";

async function approve(url: string, port: number): Promise<void> {
  await fetch(`http://127.0.0.1:${port}${new URL(url).pathname}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ password: PASSWORD, decision: "approve" }),
  });
}

describe("channel tools", () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = await startHarness({ OWNER_PASSWORD: PASSWORD });
  });

  afterEach(async () => {
    await harness.stop();
  });

  async function connected() {
    const result = await harness.connected();
    result.port.chats = [chat("1@c.us", { name: "Ali" })];
    result.port.channels = [{ id: "555@newsletter", name: "News", description: "", muted: false }];
    return result;
  }

  it("lists and searches channels, and looks up a link", async () => {
    const { id } = await connected();

    expect(
      (await harness.call("wa_list_channels", { account_id: id })).data["channels"],
    ).toHaveLength(1);
    expect(
      (await harness.call("wa_list_channels", { account_id: id, query: "Sports" })).data[
        "channels"
      ],
    ).toEqual([]);
    expect(
      (
        await harness.call("wa_get_channel_by_invite", {
          account_id: id,
          invite_code: "https://whatsapp.com/channel/ChannelCode123",
        })
      ).data,
    ).toMatchObject({ channel: { id: "555@newsletter" } });
    expect(
      (
        await harness.call("wa_get_channel_by_invite", {
          account_id: id,
          invite_code: "Unknown1234",
        })
      ).isError,
    ).toBe(true);
  });

  it("follows, creates, changes a channel and accepts an admin invitation at once", async () => {
    const { id, port } = await connected();

    await harness.call("wa_follow_channel", {
      account_id: id,
      channel_id: "555@newsletter",
      follow: true,
    });
    expect(
      (await harness.call("wa_create_channel", { account_id: id, name: "Shop" })).data,
    ).toEqual({
      status: "created",
      channel_id: "555@newsletter",
      invite_link: "https://whatsapp.com/channel/ChannelCode123",
    });
    await harness.call("wa_update_channel", {
      account_id: id,
      channel_id: "555@newsletter",
      description: "New",
    });
    await harness.call("wa_manage_channel", {
      account_id: id,
      channel_id: "555@newsletter",
      action: "accept",
    });
    expect(
      (await harness.call("wa_update_channel", { account_id: id, channel_id: "555@newsletter" }))
        .isError,
    ).toBe(true);

    expect(port.changes).toEqual([
      "follow:555@newsletter:true",
      "channel:Shop:",
      'update-channel:555@newsletter:{"description":"New"}',
      "channel-admin:555@newsletter:accept:null",
    ]);
  });

  it("changes a channel's picture and reactions, and refuses an empty picture", async () => {
    const { id, port } = await connected();

    await harness.call("wa_update_channel", {
      account_id: id,
      channel_id: "555@newsletter",
      image_base64: Buffer.from("png bytes").toString("base64"),
      mime_type: "image/png",
      reactions: "basic",
    });
    expect(
      (
        await harness.call("wa_update_channel", {
          account_id: id,
          channel_id: "555@newsletter",
          image_base64: "",
          mime_type: "image/png",
        })
      ).isError,
    ).toBe(true);

    expect(port.changes).toEqual([
      'update-channel:555@newsletter:{"reactions":"basic","picture":9}',
    ]);
  });

  it("reads and writes a customer note", async () => {
    const { id } = await connected();

    await harness.call("wa_set_customer_note", {
      account_id: id,
      chat_id: "1@c.us",
      note: "Pays late",
    });

    expect(
      (await harness.call("wa_get_customer_note", { account_id: id, chat_id: "1@c.us" })).data,
    ).toEqual({
      note: "Pays late",
    });
  });

  it.each([
    [
      "wa_manage_channel",
      { channel_id: "555@newsletter", action: "transfer", contact_id: "1@c.us" },
      "channel-admin:555@newsletter:transfer:1@c.us",
    ],
    [
      "wa_manage_channel",
      { channel_id: "555@newsletter", action: "delete" },
      "delete-channel:555@newsletter",
    ],
    [
      "wa_delete_status",
      { message_id: "true_status@broadcast_ABC" },
      "delete-status:true_status@broadcast_ABC",
    ],
    ["wa_delete_chat", { chat_id: "1@c.us" }, "delete-chat:1@c.us"],
    ["wa_delete_chat", { chat_id: "1@c.us", clear_only: true }, "clear-chat:1@c.us"],
  ])("%s waits for the owner's approval", async (tool, args, change) => {
    const { id, port } = await connected();

    const asked = await harness.call(tool, { account_id: id, ...args });
    expect(asked.data).toMatchObject({ status: "waiting_for_owner" });
    expect(port.changes).toEqual([]);

    await approve(String(asked.data["approval_url"]), harness.server.port);
    expect(port.changes).toEqual([change]);
  });

  it("needs a contact for admin actions", async () => {
    const { id } = await connected();

    expect(
      (
        await harness.call("wa_manage_channel", {
          account_id: id,
          channel_id: "555@newsletter",
          action: "invite",
        })
      ).text,
    ).toContain("contact_id");
  });

  it.each([
    ["wa_post_status", {}, "status@broadcast"],
    ["wa_post_to_channel", { channel_id: "555@newsletter" }, "555@newsletter"],
  ])("%s posts only after approval, once", async (tool, args, target) => {
    const { id, port } = await connected();

    const asked = await harness.call(tool, { account_id: id, text: "Eid Mubarak", ...args });
    expect(port.sent).toEqual([]);
    await approve(String(asked.data["approval_url"]), harness.server.port);

    expect(port.sent).toEqual([{ chatId: target, text: "Eid Mubarak" }]);
    expect(
      (await harness.call("wa_get_approval", { approval_id: asked.data["approval_id"] })).data,
    ).toMatchObject({
      result: { status: "posted" },
    });
  });

  it("reports an unconfirmed post as unknown", async () => {
    const { id, port } = await connected();
    port.nextSend = "unknown";

    const asked = await harness.call("wa_post_status", { account_id: id, text: "Hello" });
    await approve(String(asked.data["approval_url"]), harness.server.port);

    expect(
      (await harness.call("wa_get_approval", { approval_id: asked.data["approval_id"] })).data,
    ).toMatchObject({
      result: { status: "unknown" },
    });
  });
});
