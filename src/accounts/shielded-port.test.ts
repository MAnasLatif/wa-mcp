import { describe, expect, it } from "vitest";
import { chat, FakePort, message } from "../testing/fake-whatsapp.js";
import { NotFoundError } from "./errors.js";
import { HIDE_FOR_MS, messageKey, SECURITY_PREFIX, SecurityMessages } from "./security-messages.js";
import { shieldPort } from "./shielded-port.js";
import type { MessageView } from "./whatsapp-port.js";

const ACCOUNT = "acc_1";
const SELF = "999@c.us";

function own(number: number, body: string, chatId = SELF): MessageView {
  return { ...message(chatId, number, body), id: `true_${chatId}_K${number}`, fromMe: true };
}

function setup(now: () => number = Date.now) {
  const inner = new FakePort();
  inner.chats = [chat(SELF, { name: "You" }), chat("1@c.us", { name: "Ali" })];
  const security = new SecurityMessages(now);
  const port = shieldPort(inner, ACCOUNT, security);
  return { inner, security, port };
}

describe("security messages", () => {
  it("compares only the key of a message ID, which every form of the chat ID shares", () => {
    expect(messageKey("true_999@c.us_3EB0AA")).toBe("3EB0AA");
    expect(messageKey("true_146@lid_3EB0AA")).toBe("3EB0AA");
    expect(messageKey("true_120@g.us_3EB0AA_146@lid")).toBe("3EB0AA");
    expect(messageKey("odd")).toBe("odd");
  });

  it("hides by ID, by marker and by the prefix, and forgets after the time", () => {
    let now = 1_000;
    const security = new SecurityMessages(() => now);
    const marker = SecurityMessages.newMarker();
    expect(marker).toMatch(/^#[0-9a-f]{12}$/);
    security.hideMarker(ACCOUNT, marker);
    security.hideMessage(ACCOUNT, "true_999@c.us_K1");

    expect(security.isHiddenId(ACCOUNT, "true_146@lid_K1")).toBe(true);
    expect(security.isHidden(ACCOUNT, own(2, `PIN ${marker}`))).toBe(true);
    expect(security.isHidden(ACCOUNT, own(3, `${SECURITY_PREFIX}: alert`))).toBe(true);
    expect(security.isHidden("acc_other", own(4, `PIN ${marker}`))).toBe(false);
    // Someone else's message with the prefix is not the server's.
    expect(security.isHidden(ACCOUNT, message("1@c.us", 5, `${SECURITY_PREFIX}: fake`))).toBe(
      false,
    );

    now += HIDE_FOR_MS;
    expect(security.isHiddenId(ACCOUNT, "true_999@c.us_K1")).toBe(false);
    expect(security.isHidden(ACCOUNT, own(2, `PIN ${marker}`))).toBe(false);
    // The prefix keeps the account's own security messages hidden after a restart.
    expect(security.isHidden(ACCOUNT, own(3, `${SECURITY_PREFIX}: alert`))).toBe(true);

    security.hideMessage(ACCOUNT, "true_999@c.us_K9");
    security.forgetAccount(ACCOUNT);
    expect(security.isHiddenId(ACCOUNT, "true_999@c.us_K9")).toBe(false);
  });

  it("keeps a bounded number of entries per account", () => {
    const security = new SecurityMessages();
    for (let index = 0; index < 600; index += 1) {
      security.hideMessage(ACCOUNT, `true_999@c.us_K${index}`);
    }
    expect(security.isHiddenId(ACCOUNT, "true_999@c.us_K0")).toBe(false);
    expect(security.isHiddenId(ACCOUNT, "true_999@c.us_K599")).toBe(true);
  });
});

describe("shielded port", () => {
  it("leaves security messages out of every list of messages", async () => {
    const { inner, security, port } = setup();
    const marker = SecurityMessages.newMarker();
    security.hideMarker(ACCOUNT, marker);
    const pin = own(1, `${SECURITY_PREFIX}: PIN 482913 ${marker}`);
    const note = own(2, "My own note");
    inner.messages.set(SELF, [pin, note]);
    inner.pinned.set(SELF, [pin, note]);

    expect(await port.readMessages(SELF, 20)).toEqual([note]);
    expect(await port.searchMessages("PIN", { page: 1, limit: 20 })).toEqual([]);
    expect(await port.searchMessages("", { chatId: SELF, page: 1, limit: 20 })).toEqual([note]);
    expect(await port.getPinnedMessages(SELF)).toEqual([note]);
  });

  it("hides a message by its marker, also before its ID is known", async () => {
    const { inner, security, port } = setup();
    const marker = SecurityMessages.newMarker();
    security.hideMarker(ACCOUNT, marker);
    // Without the prefix, only the marker gives it away.
    inner.messages.set(SELF, [own(1, `code ${marker}`)]);

    expect(await port.readMessages(SELF, 20)).toEqual([]);
  });

  it("answers not found for a security message by its ID, for reading and for every change", async () => {
    const { inner, security, port } = setup();
    const id = "true_999@c.us_K1";
    security.hideMessage(ACCOUNT, id);
    inner.files.set(id, { mimeType: "image/png", fileName: null, bytes: Buffer.from("x") });

    const calls: Array<() => Promise<unknown>> = [
      () => port.getMessage(id),
      () => port.getMessageDetails(id),
      () => port.openMedia(id),
      () => port.deleteMessage(id, true),
      () => port.react(id, "👍"),
      () => port.editMessage(id, "changed"),
      () => port.forwardMessage(id, "1@c.us"),
      () => port.starMessage(id, true),
      () => port.votePoll(id, ["A"]),
      () => port.respondToEvent(id, "going"),
      () => port.pinMessage(id, 60),
      () => port.deleteStatus(id),
      () => port.send({ chatId: SELF, text: "Quoting it", replyTo: id }),
    ];
    for (const call of calls) {
      await expect(call()).rejects.toThrow(NotFoundError);
    }
    // Under the other form of the account's own ID, too.
    await expect(port.getMessage("true_146@lid_K1")).rejects.toThrow(NotFoundError);
    expect(inner.changes).toEqual([]);
    expect(inner.sent).toEqual([]);
    expect(inner.opened).toBe(0);
  });

  it("answers not found when a message read by its ID turns out to be one", async () => {
    const { inner, port } = setup();
    const pin = own(1, `${SECURITY_PREFIX}: PIN 482913`);
    inner.messages.set(SELF, [pin]);

    await expect(port.getMessage(pin.id)).rejects.toThrow(NotFoundError);
    await expect(port.getMessageDetails(pin.id)).rejects.toThrow(NotFoundError);
  });

  it("drops a quoted security message from the details of a reply", async () => {
    const { inner, port } = setup();
    const reply = own(2, "Which one?");
    inner.messages.set(SELF, [reply]);
    inner.getMessageDetails = async () => ({
      message: reply,
      reactions: [],
      receipts: null,
      quoted: own(1, `${SECURITY_PREFIX}: PIN 482913`),
    });

    const details = await port.getMessageDetails(reply.id);

    expect(details).not.toHaveProperty("quoted");
    expect(details.message).toEqual(reply);
  });

  it("keeps the server's prefix for the server", async () => {
    const { inner, port } = setup();
    inner.messages.set(SELF, [own(1, "Note")]);

    await expect(port.send({ chatId: SELF, text: ` ${SECURITY_PREFIX}: PIN 1` })).rejects.toThrow(
      "reserved",
    );
    await expect(port.editMessage("true_999@c.us_K1", `${SECURITY_PREFIX}: x`)).rejects.toThrow(
      "reserved",
    );
    expect(inner.sent).toEqual([]);
    expect(inner.changes).toEqual([]);
  });

  it("passes everything else through unchanged", async () => {
    const { inner, port } = setup();
    const note = own(1, "Note");
    inner.messages.set(SELF, [note]);

    expect(port.ownId()).toBe(SELF);
    expect(await port.getMessage(note.id)).toEqual(note);
    await port.react(note.id, "👍");
    await port.send({ chatId: "1@c.us", text: "Hi", replyTo: note.id });
    expect(inner.changes).toEqual([`react:${note.id}:👍`]);
    expect(inner.sent).toEqual([{ chatId: "1@c.us", text: "Hi", replyTo: note.id }]);
    expect((await port.listChats()).map((item) => item.id)).toEqual([SELF, "1@c.us"]);
  });
});
