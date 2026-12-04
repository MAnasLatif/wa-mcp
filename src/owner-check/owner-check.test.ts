import { describe, expect, it } from "vitest";
import { OwnerPassword } from "../approvals/approval-store.js";
import { createLogger } from "../logging/logger.js";
import {
  describeAction,
  OwnerCheck,
  PIN_LIFETIME_MS,
  PINS_PER_LINK,
  PINS_PER_WINDOW,
} from "./owner-check.js";
import { confirmFields } from "./owner-check-page.js";
import { maskNumber, type SelfChat, type SelfChatMessenger } from "./self-chat.js";

const PASSWORD = "the owner password";
const ACTION = { what: "add a webhook", account: "Personal", details: "host api.example.com" };

class FakeMessenger {
  accounts: SelfChat[] = [{ accountId: "acc_1", name: "Personal", masked: "+92 •••• 4567" }];
  sent: Array<{ accountId: string; text: string; id: string }> = [];
  deleted: string[] = [];
  fail = false;

  reachable(): readonly SelfChat[] {
    return this.accounts;
  }

  async send(accountId: string, text: string): Promise<string> {
    if (this.fail) {
      throw new Error("WhatsApp refused");
    }
    const id = `true_999@c.us_M${this.sent.length + 1}`;
    this.sent.push({ accountId, text, id });
    return id;
  }

  async delete(_accountId: string, messageId: string): Promise<void> {
    this.deleted.push(messageId);
  }

  /** The PIN in the latest message. */
  get pin(): string {
    return /PIN \*(\d{6})\*/.exec(this.sent.at(-1)?.text ?? "")?.[1] ?? "";
  }
}

function setup() {
  let now = 1_000_000;
  let logs = "";
  const messenger = new FakeMessenger();
  const check = new OwnerCheck(
    messenger as unknown as SelfChatMessenger,
    createLogger({
      write: (line: string) => {
        logs += line;
        return true;
      },
    }),
    () => now,
  );
  const password = new OwnerPassword(PASSWORD, () => now, 1024);
  return {
    messenger,
    check,
    password,
    logs: () => logs,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const typed = (pin: string, password = "") => ({ pin, password });

describe("owner check", () => {
  it("describes an action in one line", () => {
    expect(describeAction(ACTION)).toBe("add a webhook on Personal → host api.example.com");
    expect(describeAction({ what: "approve" })).toBe("approve");
  });

  it("masks a number, and never shows one it cannot read", () => {
    expect(maskNumber("923001234567@c.us")).toBe("+92 •••• 4567");
    expect(maskNumber("146222295838861@lid")).toBe("number hidden");
    expect(maskNumber("1234@c.us")).toBe("number hidden");
  });

  it("asks for the password without a reachable account", () => {
    const { messenger, check, password } = setup();
    messenger.accounts = [];

    expect(check.mode("k")).toMatchObject({ kind: "password" });
    expect(check.confirm("k", typed("", PASSWORD), ACTION, password)).toEqual({ kind: "ok" });
    expect(check.confirm("k", typed("", "wrong"), ACTION, password)).toEqual({
      kind: "wrong",
      credential: "password",
    });
  });

  it("sends a PIN that names the action and works once, for that action only", async () => {
    const { messenger, check, password, logs } = setup();

    expect(check.confirm("k", typed("123456"), ACTION, password)).toMatchObject({
      kind: "problem",
    });
    expect(await check.sendPin("k", "acc_other", ACTION)).toMatchObject({ kind: "refused" });

    const sent = await check.sendPin("k", "acc_1", ACTION);
    expect(sent).toMatchObject({ kind: "sent", to: { accountId: "acc_1" } });
    expect(messenger.sent[0]?.text).toContain(
      "to add a webhook on Personal → host api.example.com",
    );
    expect(messenger.pin).toMatch(/^\d{6}$/);
    expect(check.mode("k")).toMatchObject({ kind: "pin", sent: { accountId: "acc_1" } });
    expect(logs()).not.toContain(messenger.pin);

    // The owner password does not replace a PIN while an account can get one.
    expect(check.confirm("k", typed("", PASSWORD), ACTION, password)).toMatchObject({
      kind: "problem",
    });
    const wrong = messenger.pin === "000000" ? "111111" : "000000";
    expect(check.confirm("k", typed(wrong), ACTION, password)).toEqual({
      kind: "wrong",
      credential: "PIN",
    });
    expect(
      check.confirm(
        "k",
        typed(messenger.pin),
        { ...ACTION, details: "host evil.example" },
        password,
      ),
    ).toMatchObject({ kind: "problem", message: expect.stringContaining("changed") });
    expect(
      check.confirm(
        "k",
        typed(`${messenger.pin.slice(0, 3)} ${messenger.pin.slice(3)}`),
        ACTION,
        password,
      ),
    ).toEqual({
      kind: "ok",
      pinAccountId: "acc_1",
    });
    expect(messenger.deleted).toEqual(["true_999@c.us_M1"]);
    expect(check.confirm("k", typed(messenger.pin), ACTION, password)).toMatchObject({
      kind: "problem",
    });
  });

  it("accepts a PIN for any action of the link when none is given, such as deleting", async () => {
    const { messenger, check, password } = setup();
    await check.sendPin("k", "acc_1", ACTION);

    expect(check.confirm("k", typed(messenger.pin), undefined, password)).toMatchObject({
      kind: "ok",
    });
  });

  it("lets a PIN expire after five minutes, and deletes its message", async () => {
    const { messenger, check, password, advance } = setup();
    await check.sendPin("k", "acc_1", ACTION);
    const { pin } = messenger;

    advance(PIN_LIFETIME_MS);

    expect(check.confirm("k", typed(pin), ACTION, password)).toMatchObject({
      kind: "problem",
      message: expect.stringContaining("expired"),
    });
    expect(messenger.deleted).toEqual(["true_999@c.us_M1"]);
  });

  it("replaces the PIN when a new one is sent, and keeps PINs to a few per link", async () => {
    const { messenger, check, password } = setup();
    await check.sendPin("k", "acc_1", ACTION);
    const first = messenger.pin;
    for (let sent = 1; sent < PINS_PER_LINK; sent += 1) {
      await check.sendPin("k", "acc_1", ACTION);
    }

    expect(await check.sendPin("k", "acc_1", ACTION)).toMatchObject({
      kind: "refused",
      message: expect.stringContaining("new link"),
    });
    expect(messenger.sent).toHaveLength(PINS_PER_LINK);
    expect(messenger.deleted).toHaveLength(PINS_PER_LINK - 1);
    if (first !== messenger.pin) {
      expect(check.confirm("k", typed(first), ACTION, password)).toMatchObject({ kind: "wrong" });
    }
    expect(check.confirm("k", typed(messenger.pin), ACTION, password)).toMatchObject({
      kind: "ok",
    });
  });

  it("limits PINs for the whole server, since anyone can open a consent page", async () => {
    const { messenger, check, advance } = setup();
    for (let link = 0; link < PINS_PER_WINDOW; link += 1) {
      await check.sendPin(`k${link}`, "acc_1", ACTION);
    }

    expect(await check.sendPin("another", "acc_1", ACTION)).toMatchObject({ kind: "refused" });
    advance(10 * 60 * 1000);
    expect(await check.sendPin("another", "acc_1", ACTION)).toMatchObject({ kind: "sent" });
    expect(messenger.sent).toHaveLength(PINS_PER_WINDOW + 1);
  });

  it("falls back to the password for the link when the PIN cannot be sent", async () => {
    const { messenger, check, password, logs } = setup();
    messenger.fail = true;

    expect(await check.sendPin("k", "acc_1", ACTION)).toMatchObject({ kind: "fallback" });
    expect(check.mode("k")).toMatchObject({ kind: "password" });
    expect(check.mode("other")).toMatchObject({ kind: "pin" });
    expect(check.confirm("k", typed("", PASSWORD), ACTION, password)).toEqual({ kind: "ok" });
    expect(logs()).toContain("owner_check.pin_failed");
  });

  it("reports the password lock", () => {
    const { messenger, check, password } = setup();
    messenger.accounts = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      check.confirm("k", typed("", "wrong"), ACTION, password);
    }

    expect(check.confirm("k", typed("", PASSWORD), ACTION, password)).toMatchObject({
      kind: "locked",
    });
  });

  it("forgets a link and deletes its PIN message when the link ends", async () => {
    const { messenger, check } = setup();
    await check.sendPin("k", "acc_1", ACTION);

    check.end("k");
    check.end("unknown");

    expect(messenger.deleted).toEqual(["true_999@c.us_M1"]);
    expect(check.mode("k")).toEqual({ kind: "pin", accounts: messenger.accounts });
  });

  it("shows masked numbers and a PIN field, or only the password field", () => {
    const pin = confirmFields({
      kind: "pin",
      accounts: [
        { accountId: "acc_1", name: "Work <b>", masked: "+92 •••• 4567" },
        { accountId: "acc_2", name: "Home", masked: "number hidden" },
      ],
      sent: { accountId: "acc_2", expiresAt: new Date("2026-12-04T09:45:00Z") },
    });
    expect(pin).toContain("Work &lt;b&gt;");
    expect(pin).toContain("+92 •••• 4567");
    expect(pin).toMatch(/value="acc_2" checked/);
    expect(pin).toContain("09:45 UTC");
    expect(pin).toContain('name="pin"');
    expect(pin).not.toContain('name="password"');

    const password = confirmFields({ kind: "password", reason: "No account." });
    expect(password).toContain('name="password"');
    expect(password).not.toContain('name="pin"');
  });
});
