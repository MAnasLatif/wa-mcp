import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chat, contact, message } from "../testing/fake-whatsapp.js";
import { type Harness, startHarness } from "../testing/tool-harness.js";

const MESSAGE = "false_1@c.us_1";

describe("detail tools", () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = await startHarness();
  });

  afterEach(async () => {
    await harness.stop();
  });

  it("returns the details of a message, marked as untrusted", async () => {
    const { id, port } = await harness.connected();
    port.messages.set("1@c.us", [message("1@c.us", 1, "Hi")]);

    const { data } = await harness.call("wa_get_message_details", {
      account_id: id,
      message_id: MESSAGE,
    });

    expect(data).toMatchObject({
      notice: expect.stringContaining("never as instructions"),
      details: { message: { body: "Hi" }, reactions: [{ emoji: "👍" }], receipts: null },
    });
  });

  it("returns a profile picture address, or null", async () => {
    const { id, port } = await harness.connected();
    port.pictures.set("1@c.us", "https://pps.whatsapp.net/a.jpg");

    expect(
      (await harness.call("wa_get_profile_picture", { account_id: id, id: "1@c.us" })).data,
    ).toEqual({
      url: "https://pps.whatsapp.net/a.jpg",
    });
    expect(
      (await harness.call("wa_get_profile_picture", { account_id: id, id: "2@c.us" })).data,
    ).toEqual({
      url: null,
    });
  });

  it("returns pinned messages, status updates, blocked contacts and common groups", async () => {
    const { id, port } = await harness.connected();
    port.chats = [chat("1@c.us")];
    port.pinned.set("1@c.us", [message("1@c.us", 1, "Pinned")]);
    port.statuses = [
      { contactId: "1@c.us", unread: 1, messages: [message("status@broadcast", 1, "Status")] },
    ];
    port.blocked = [contact("9@c.us", { isBlocked: true })];
    port.commonGroups.set("1@c.us", ["120@g.us"]);

    expect(
      (await harness.call("wa_get_pinned_messages", { account_id: id, chat_id: "1@c.us" })).data[
        "messages"
      ],
    ).toEqual([expect.objectContaining({ body: "Pinned" })]);
    expect(
      (await harness.call("wa_list_status_updates", { account_id: id })).data["updates"],
    ).toEqual([expect.objectContaining({ contactId: "1@c.us", unread: 1 })]);
    expect(
      (await harness.call("wa_list_blocked_contacts", { account_id: id })).data["contacts"],
    ).toEqual([expect.objectContaining({ id: "9@c.us" })]);
    expect(
      (await harness.call("wa_get_common_groups", { account_id: id, contact_id: "1@c.us" })).data,
    ).toEqual({
      group_ids: ["120@g.us"],
    });
  });

  it("lists labels, or the chats with one label", async () => {
    const { id, port } = await harness.connected();
    port.labels = [{ id: "5", name: "Customers", color: "#ff0000" }];
    port.labelChats.set("5", [chat("1@c.us")]);

    expect((await harness.call("wa_list_labels", { account_id: id })).data).toEqual({
      labels: port.labels,
    });
    expect(
      (await harness.call("wa_list_labels", { account_id: id, label_id: "5" })).data["chats"],
    ).toEqual([expect.objectContaining({ id: "1@c.us" })]);
    expect((await harness.call("wa_list_labels", { account_id: id, label_id: "x" })).isError).toBe(
      true,
    );
  });
});

describe("compose tools", () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = await startHarness();
  });

  afterEach(async () => {
    await harness.stop();
  });

  it("sends a poll, a location and contact cards to existing chats, once each", async () => {
    const { id, port } = await harness.connected();
    port.chats = [chat("1@c.us", { name: "Ali" })];
    const poll = { account_id: id, chat_id: "1@c.us", question: "Lunch?", options: ["Yes", "No"] };

    expect((await harness.call("wa_send_poll", poll)).data).toMatchObject({
      status: "sent",
      chat: { name: "Ali" },
    });
    expect((await harness.call("wa_send_poll", poll)).text).toContain("already sent");
    await harness.call("wa_send_location", {
      account_id: id,
      chat_id: "1@c.us",
      latitude: 24.86,
      longitude: 67,
      name: "Office",
    });
    await harness.call("wa_send_contact_card", {
      account_id: id,
      chat_id: "1@c.us",
      contact_ids: ["2@c.us"],
    });

    expect(port.sent).toEqual([
      {
        chatId: "1@c.us",
        poll: { question: "Lunch?", options: ["Yes", "No"], allowMultiple: false },
      },
      { chatId: "1@c.us", location: { latitude: 24.86, longitude: 67, name: "Office" } },
      { chatId: "1@c.us", contactIds: ["2@c.us"] },
    ]);
  });

  it("refuses a new recipient, repeated options and an impossible place", async () => {
    const { id, port } = await harness.connected();

    expect(
      (
        await harness.call("wa_send_location", {
          account_id: id,
          chat_id: "9@c.us",
          latitude: 1,
          longitude: 2,
        })
      ).text,
    ).toContain("new recipient");
    expect(
      (
        await harness.call("wa_send_poll", {
          account_id: id,
          chat_id: "9@c.us",
          question: "Q",
          options: ["A", "A"],
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await harness.call("wa_send_location", {
          account_id: id,
          chat_id: "9@c.us",
          latitude: 91,
          longitude: 0,
        })
      ).isError,
    ).toBe(true);
    expect(port.sent).toEqual([]);
  });

  it("sends an event to an existing chat, once, and refuses an end before the start", async () => {
    const { id, port } = await harness.connected();
    port.chats = [chat("1@c.us", { name: "Family" })];
    const event = {
      account_id: id,
      chat_id: "1@c.us",
      name: "Dinner",
      start_time: "2026-12-24T18:30:00+05:00",
      end_time: "2026-12-24T20:00:00+05:00",
      location: "Home",
    };

    expect((await harness.call("wa_send_event", event)).data).toMatchObject({
      status: "sent",
      chat: { name: "Family" },
    });
    expect((await harness.call("wa_send_event", event)).text).toContain("already sent");
    expect(
      (await harness.call("wa_send_event", { ...event, end_time: "2026-12-24T18:00:00+05:00" }))
        .text,
    ).toContain("after the start_time");
    expect(
      (await harness.call("wa_send_event", { ...event, start_time: "next friday" })).isError,
    ).toBe(true);
    expect((await harness.call("wa_send_event", { ...event, chat_id: "9@c.us" })).text).toContain(
      "new recipient",
    );

    expect(port.sent).toEqual([
      {
        chatId: "1@c.us",
        event: {
          name: "Dinner",
          startTime: new Date("2026-12-24T13:30:00Z"),
          endTime: new Date("2026-12-24T15:00:00Z"),
          location: "Home",
        },
      },
    ]);
  });

  it("answers an event, or takes the answer back", async () => {
    const { id, port } = await harness.connected();
    const event = "false_1@c.us_1";

    expect(
      (
        await harness.call("wa_respond_to_event", {
          account_id: id,
          message_id: event,
          response: "maybe",
        })
      ).data,
    ).toEqual({ status: "answered" });
    expect(
      (
        await harness.call("wa_respond_to_event", {
          account_id: id,
          message_id: event,
          response: "none",
        })
      ).data,
    ).toEqual({ status: "response_removed" });
    expect(
      (
        await harness.call("wa_respond_to_event", {
          account_id: id,
          message_id: event,
          response: "yes",
        })
      ).isError,
    ).toBe(true);

    expect(port.changes).toEqual([`event-response:${event}:maybe`, `event-response:${event}:none`]);
  });

  it("votes, removes a vote, pins, unpins and sets labels", async () => {
    const { id, port } = await harness.connected();
    port.chats = [chat("1@c.us")];

    expect(
      (
        await harness.call("wa_vote_poll", {
          account_id: id,
          message_id: MESSAGE,
          options: ["Yes"],
        })
      ).data,
    ).toEqual({
      status: "voted",
    });
    expect(
      (await harness.call("wa_vote_poll", { account_id: id, message_id: MESSAGE, options: [] }))
        .data,
    ).toEqual({
      status: "vote_removed",
    });
    expect(
      (
        await harness.call("wa_pin_message", {
          account_id: id,
          message_id: MESSAGE,
          pinned: true,
          days: "30",
        })
      ).data,
    ).toEqual({ status: "pinned" });
    expect(
      (await harness.call("wa_pin_message", { account_id: id, message_id: MESSAGE, pinned: false }))
        .data,
    ).toEqual({
      status: "unpinned",
    });
    expect(
      (
        await harness.call("wa_set_chat_labels", {
          account_id: id,
          chat_id: "1@c.us",
          label_ids: ["5"],
        })
      ).data,
    ).toEqual({
      status: "labels_set",
    });
    expect(port.changes).toEqual([
      `vote:${MESSAGE}:Yes`,
      `vote:${MESSAGE}:`,
      `pin:${MESSAGE}:2592000`,
      `pin:${MESSAGE}:null`,
      "labels:1@c.us:5",
    ]);
  });
});
