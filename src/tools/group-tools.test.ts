import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chat, contact } from "../testing/fake-whatsapp.js";
import { type Harness, startHarness } from "../testing/tool-harness.js";

const PASSWORD = "the owner's own password";

async function approve(url: string, port: number): Promise<void> {
  const { pathname } = new URL(url);
  await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", host: "localhost" },
    body: new URLSearchParams({ password: PASSWORD, decision: "approve" }),
  });
}

describe("group tools", () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = await startHarness({ OWNER_PASSWORD: PASSWORD });
  });

  afterEach(async () => {
    await harness.stop();
  });

  async function withGroup() {
    const connected = await harness.connected();
    connected.port.chats = [chat("120@g.us", { name: "Family" }), chat("1@c.us", { name: "Ali" })];
    connected.port.contacts = [contact("1@c.us", { name: "Ali" })];
    return connected;
  }

  it("reads the invite link, an invite and join requests", async () => {
    const { id } = await withGroup();

    expect(
      (await harness.call("wa_get_group_invite", { account_id: id, chat_id: "120@g.us" })).data,
    ).toEqual({
      code: "AbCdEfGhIjKlMnOp",
      link: "https://chat.whatsapp.com/AbCdEfGhIjKlMnOp",
    });
    expect(
      (
        await harness.call("wa_get_invite_info", {
          account_id: id,
          invite_code: "https://chat.whatsapp.com/AbCdEfGhIjKlMnOp",
        })
      ).data,
    ).toMatchObject({ group: { subject: "Family", size: 5 } });
    expect(
      (await harness.call("wa_get_invite_info", { account_id: id, invite_code: "Unknown123456" }))
        .isError,
    ).toBe(true);
    expect(
      (await harness.call("wa_get_membership_requests", { account_id: id, chat_id: "120@g.us" }))
        .data,
    ).toEqual({
      requests: [{ id: "5@c.us", requestedAt: "2026-12-01T10:00:00.000Z" }],
    });
  });

  it("changes a group and replaces its invite, and refuses a chat that is not a group", async () => {
    const { id, port } = await withGroup();

    const changed = await harness.call("wa_update_group", {
      account_id: id,
      chat_id: "120@g.us",
      subject: "Family 2",
      only_admins_send: true,
      revoke_invite: true,
    });

    expect(changed.data).toMatchObject({
      status: "changed",
      new_invite_link: "https://chat.whatsapp.com/NewCodeNewCode12",
    });
    expect(port.changes).toEqual([
      'group:120@g.us:{"subject":"Family 2","messagesAdminsOnly":true}',
      "revoke:120@g.us",
    ]);
    expect(
      (await harness.call("wa_update_group", { account_id: id, chat_id: "1@c.us", subject: "x" }))
        .text,
    ).toBe("This chat is not a group.");
    expect(
      (await harness.call("wa_update_group", { account_id: id, chat_id: "120@g.us" })).text,
    ).toContain("at least one change");
  });

  it("sets and removes pictures of the account and of a group", async () => {
    const { id, port } = await withGroup();
    const image = Buffer.from("png bytes").toString("base64");

    await harness.call("wa_set_profile_picture", {
      account_id: id,
      image_base64: image,
      mime_type: "image/png",
    });
    await harness.call("wa_set_profile_picture", {
      account_id: id,
      chat_id: "120@g.us",
      remove: true,
    });
    expect((await harness.call("wa_set_profile_picture", { account_id: id })).isError).toBe(true);
    expect(
      (await harness.call("wa_set_profile_picture", { account_id: id, image_base64: image }))
        .isError,
    ).toBe(true);

    expect(port.changes).toEqual(["picture:null:9", "picture:120@g.us:none"]);
  });

  it("joins a group, adds members and answers requests at once", async () => {
    const { id, port } = await withGroup();

    expect(
      (await harness.call("wa_join_group", { account_id: id, invite_code: "AbCdEfGhIjKlMnOp" }))
        .data,
    ).toEqual({
      status: "joined",
      chat_id: "120@g.us",
    });
    expect(
      (
        await harness.call("wa_manage_group_members", {
          account_id: id,
          chat_id: "120@g.us",
          action: "add",
          member_ids: ["2@c.us"],
        })
      ).data,
    ).toEqual({ results: [{ id: "2@c.us", ok: true, message: "Done." }] });
    await harness.call("wa_manage_group_members", {
      account_id: id,
      chat_id: "120@g.us",
      action: "approve",
      member_ids: ["5@c.us"],
    });

    expect(port.changes).toEqual([
      "join:AbCdEfGhIjKlMnOp",
      "members:120@g.us:add:2@c.us",
      "members:120@g.us:approve:5@c.us",
    ]);
  });

  it.each([
    [
      "wa_manage_group_members",
      { chat_id: "120@g.us", action: "remove", member_ids: ["2@c.us"] },
      "members:120@g.us:remove:2@c.us",
    ],
    [
      "wa_manage_group_members",
      { chat_id: "120@g.us", action: "promote", member_ids: ["2@c.us"] },
      "members:120@g.us:promote:2@c.us",
    ],
    ["wa_leave_group", { chat_id: "120@g.us" }, "leave:120@g.us"],
    [
      "wa_create_group",
      { name: "Trip", member_ids: ["1@c.us", "2@c.us"] },
      "create:Trip:1@c.us,2@c.us",
    ],
    ["wa_block_contact", { contact_id: "1@c.us", blocked: true }, "blocked:1@c.us:true"],
    ["wa_save_contact", { phone_number: "+92 300 1234567", delete: true }, "unsave:923001234567"],
  ])("%s waits for the owner's approval", async (tool, args, change) => {
    const { id, port } = await withGroup();

    const asked = await harness.call(tool, { account_id: id, ...args });
    expect(asked.data).toMatchObject({ status: "waiting_for_owner" });
    expect(port.changes).toEqual([]);

    await approve(String(asked.data["approval_url"]), harness.server.port);
    expect(port.changes).toEqual([change]);
  });

  it("refuses to leave a chat that is not a group", async () => {
    const { id } = await withGroup();

    expect((await harness.call("wa_leave_group", { account_id: id, chat_id: "1@c.us" })).text).toBe(
      "This chat is not a group.",
    );
  });

  it("unblocks, saves a contact and changes the profile at once", async () => {
    const { id, port } = await withGroup();

    await harness.call("wa_block_contact", {
      account_id: id,
      contact_id: "1@c.us",
      blocked: false,
    });
    await harness.call("wa_save_contact", {
      account_id: id,
      phone_number: "+92 300 1234567",
      first_name: "Ali",
    });
    await harness.call("wa_update_my_profile", { account_id: id, about: "Busy" });
    expect(
      (await harness.call("wa_save_contact", { account_id: id, phone_number: "+92 300 1234567" }))
        .text,
    ).toContain("first_name");
    expect((await harness.call("wa_update_my_profile", { account_id: id })).isError).toBe(true);

    expect(port.changes).toEqual([
      "blocked:1@c.us:false",
      "save:923001234567:Ali:",
      'profile:{"about":"Busy"}',
    ]);
  });
});
