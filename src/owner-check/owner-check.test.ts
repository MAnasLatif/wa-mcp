import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { createLogger } from "../logging/logger.js";
import {
  describeAction,
  OwnerCheck,
  PIN_LIFETIME_MS,
  PINS_PER_LINK,
  PINS_PER_WINDOW,
  SESSION_LIFETIME_MS,
} from "./owner-check.js";
import { gatePage, sessionCookie, sessionOf, typedPin, wantsPin } from "./owner-check-page.js";
import { maskNumber, type SelfChat, type SelfChatMessenger } from "./self-chat.js";

const ACTION = { what: "the page that adds a webhook", account: "Personal" };

class FakeMessenger {
  accounts: SelfChat[] = [{ accountId: "acc_1", name: "Personal", masked: "+92 •••• 4567" }];
  sent: Array<{ accountId: string; heading: string; text: string; id: string }> = [];
  deleted: string[] = [];
  fail = false;

  reachable(): readonly SelfChat[] {
    return this.accounts;
  }

  async send(accountId: string, heading: string, text: string): Promise<string> {
    if (this.fail) {
      throw new Error("WhatsApp refused");
    }
    const id = `true_999@c.us_M${this.sent.length + 1}`;
    this.sent.push({ accountId, heading, text, id });
    return id;
  }

  async delete(_accountId: string, messageId: string): Promise<void> {
    this.deleted.push(messageId);
  }

  /** The PIN in the latest message, without the space in its middle. */
  get pin(): string {
    return (
      /^\*(\d{3}) (\d{3})\*/
        .exec(this.sent.at(-1)?.text ?? "")
        ?.slice(1, 3)
        .join("") ?? ""
    );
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
  return {
    messenger,
    check,
    logs: () => logs,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const wrongOf = (pin: string) => (pin === "000000" ? "111111" : "000000");

describe("owner check", () => {
  it("describes what a PIN opens in one line", () => {
    expect(describeAction(ACTION)).toBe("the page that adds a webhook for Personal");
    expect(describeAction({ what: "the approval" })).toBe("the approval");
  });

  it("masks a number, and never shows one it cannot read", () => {
    expect(maskNumber("923001234567@c.us")).toBe("+92 •••• 4567");
    expect(maskNumber("146222295838861@lid")).toBe("number hidden");
    expect(maskNumber("1234@c.us")).toBe("number hidden");
  });

  it("says when no account is connected, and sends nothing then", async () => {
    const { messenger, check } = setup();
    messenger.accounts = [];

    expect(check.mode("k")).toEqual({ kind: "no_account" });
    expect(await check.sendPin("k", "acc_1", ACTION)).toMatchObject({ kind: "refused" });
    expect(messenger.sent).toEqual([]);
  });

  it("sends a PIN that stands out, names what it opens, and has no ID line", async () => {
    const { messenger, check, logs } = setup();

    expect(await check.sendPin("k", "acc_other", ACTION)).toMatchObject({ kind: "refused" });
    const sent = await check.sendPin("k", "acc_1", ACTION);

    expect(sent).toMatchObject({ kind: "sent", to: { accountId: "acc_1" } });
    expect(messenger.sent[0]?.heading).toBe("PIN");
    expect(messenger.sent[0]?.text).toMatch(
      /^\*\d{3} \d{3}\*\n\nOpens the page that adds a webhook for Personal\.\nWorks once, until \d\d:\d\d UTC\./,
    );
    expect(messenger.sent[0]?.text).not.toContain("#");
    expect(check.mode("k")).toMatchObject({ kind: "pin", sent: { accountId: "acc_1" } });
    expect(logs()).not.toContain(messenger.pin);
  });

  it("gives a session for the right PIN once, and only to the link it was sent for", async () => {
    const { messenger, check } = setup();

    expect(check.confirm("k", "123456")).toMatchObject({ kind: "problem" });
    await check.sendPin("k", "acc_1", ACTION);
    expect(check.confirm("k", "")).toMatchObject({ kind: "problem" });
    expect(check.confirm("k", wrongOf(messenger.pin))).toEqual({ kind: "wrong" });
    expect(check.confirm("other", messenger.pin)).toMatchObject({ kind: "problem" });

    const { pin } = messenger;
    const result = check.confirm("k", `${pin.slice(0, 3)} ${pin.slice(3)}`);

    expect(result).toMatchObject({ kind: "ok", pinAccountId: "acc_1" });
    const session = result.kind === "ok" ? result.session : "";
    expect(session).toMatch(/^[\w-]{43}$/);
    expect(check.verified("k", session)).toEqual({ pinAccountId: "acc_1" });
    expect(check.verified("k", undefined)).toBeUndefined();
    expect(check.verified("k", "x".repeat(43))).toBeUndefined();
    expect(check.verified("other", session)).toBeUndefined();
    expect(messenger.deleted).toEqual(["true_999@c.us_M1"]);
    // Used up: the same PIN does nothing more.
    expect(check.confirm("k", pin)).toMatchObject({ kind: "problem" });
  });

  it("ends a session after its time, and with its link", async () => {
    const { messenger, check, advance } = setup();
    await check.sendPin("k", "acc_1", ACTION);
    const result = check.confirm("k", messenger.pin);
    const session = result.kind === "ok" ? result.session : "";

    advance(SESSION_LIFETIME_MS - 1);
    expect(check.verified("k", session)).toBeDefined();
    advance(1);
    expect(check.verified("k", session)).toBeUndefined();

    await check.sendPin("j", "acc_1", ACTION);
    const again = check.confirm("j", messenger.pin);
    check.end("j");
    expect(check.verified("j", again.kind === "ok" ? again.session : "")).toBeUndefined();
  });

  it("lets a PIN expire after five minutes, and deletes its message", async () => {
    const { messenger, check, advance } = setup();
    await check.sendPin("k", "acc_1", ACTION);
    const { pin } = messenger;

    advance(PIN_LIFETIME_MS);

    expect(check.confirm("k", pin)).toMatchObject({
      kind: "problem",
      message: expect.stringContaining("expired"),
    });
    expect(messenger.deleted).toEqual(["true_999@c.us_M1"]);
  });

  it("replaces the PIN when a new one is sent, and keeps PINs to a few per link", async () => {
    const { messenger, check } = setup();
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
      expect(check.confirm("k", first)).toEqual({ kind: "wrong" });
    }
    expect(check.confirm("k", messenger.pin)).toMatchObject({ kind: "ok" });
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

  it("says when the PIN cannot be sent, and lets the owner try again", async () => {
    const { messenger, check, logs } = setup();
    messenger.fail = true;

    expect(await check.sendPin("k", "acc_1", ACTION)).toMatchObject({
      kind: "refused",
      message: expect.stringContaining("phone is online"),
    });
    expect(logs()).toContain("owner_check.pin_failed");
    expect(check.mode("k")).toEqual({ kind: "pin", accounts: messenger.accounts });

    messenger.fail = false;
    expect(await check.sendPin("k", "acc_1", ACTION)).toMatchObject({ kind: "sent" });
  });

  it("forgets a link and deletes its PIN message when the link ends", async () => {
    const { messenger, check } = setup();
    await check.sendPin("k", "acc_1", ACTION);

    check.end("k");
    check.end("unknown");

    expect(messenger.deleted).toEqual(["true_999@c.us_M1"]);
    expect(check.mode("k")).toEqual({ kind: "pin", accounts: messenger.accounts });
  });
});

describe("owner check page", () => {
  const request = (cookie?: string) =>
    ({ headers: cookie === undefined ? {} : { cookie } }) as IncomingMessage;

  it("reads the form", () => {
    expect(wantsPin(new URLSearchParams("owner_check=send_pin"))).toBe(true);
    expect(wantsPin(new URLSearchParams("pin=1"))).toBe(false);
    expect(typedPin(new URLSearchParams("pin=123 456"))).toBe("123 456");
    expect(typedPin(new URLSearchParams("decision=approve"))).toBeUndefined();
  });

  it("keeps one session cookie per link, which scripts and other sites cannot use", () => {
    const cookie = sessionCookie("webhook:abc", "SESSION", "/webhooks/abc");
    expect(cookie).toMatch(
      /^wa_owner_[\w-]{12}=SESSION; Path=\/webhooks\/abc; Max-Age=1800; HttpOnly; Secure; SameSite=Strict$/,
    );
    expect(cookie).not.toContain("abc=");
    const pair = cookie.split(";")[0] ?? "";

    expect(sessionOf(request(`other=1; ${pair}`), "webhook:abc")).toBe("SESSION");
    expect(sessionOf(request(pair), "webhook:xyz")).toBeUndefined();
    expect(sessionOf(request(), "webhook:abc")).toBeUndefined();
  });

  it("shows masked numbers and Send PIN, then the PIN field first, and nothing else", () => {
    const accounts = [
      { accountId: "acc_1", name: "Work <b>", masked: "+92 •••• 4567" },
      { accountId: "acc_2", name: "Home", masked: "number hidden" },
    ];
    const first = gatePage({
      title: "Add a webhook",
      intro: "This page adds a webhook.",
      mode: { kind: "pin", accounts },
      hidden: { request: "r1" },
      action: "/oauth/authorize",
      cancel: { name: "decision", value: "deny", label: "Don't allow" },
      message: "Hello",
    });
    expect(first).toContain("Work &lt;b&gt;");
    expect(first).toContain("+92 •••• 4567");
    expect(first).toContain('name="request" value="r1"');
    expect(first).toContain('action="/oauth/authorize"');
    expect(first).toContain("Don&#39;t allow");
    expect(first).toContain("Hello");
    expect(first).not.toContain('name="pin"');
    expect(first).not.toContain("password");

    const sent = gatePage({
      title: "Add a webhook",
      intro: "This page adds a webhook.",
      mode: {
        kind: "pin",
        accounts,
        sent: { accountId: "acc_2", expiresAt: new Date("2026-12-04T09:45:00Z") },
      },
    });
    expect(sent).toMatch(/value="acc_2" checked/);
    expect(sent).toContain("09:45 UTC");
    // Enter in the PIN field presses the first button, which must open and not send.
    expect(sent.indexOf('name="pin"')).toBeLessThan(sent.indexOf("Send a new PIN"));
    expect(sent.indexOf(">Open<")).toBeLessThan(sent.indexOf("Send a new PIN"));

    const none = gatePage({ title: "T", intro: "I.", mode: { kind: "no_account" } });
    expect(none).toContain("Connect an account first");
    expect(none).not.toContain("Send PIN");
  });
});
