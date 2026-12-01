import { describe, expect, it } from "vitest";
import { REPEAT_WINDOW_MS, SendJournal, sendKey } from "./send-journal.js";

describe("sendKey", () => {
  it("tells the parts apart, and keeps no content", () => {
    expect(sendKey(["ab", "c"])).not.toBe(sendKey(["a", "bc"]));
    expect(sendKey(["a", undefined])).not.toBe(sendKey(["a", ""]));
    expect(sendKey([Buffer.from("x")])).toBe(sendKey(["x"]));
    expect(sendKey(["secret text"])).not.toContain("secret");
  });
});

describe("SendJournal", () => {
  it("refuses the same send within ten minutes, and says when it happened", () => {
    let now = Date.UTC(2026, 11, 1, 10, 0, 0);
    const journal = new SendJournal(() => now);
    journal.begin("key", false);
    journal.finish("key", "sent");

    expect(() => journal.begin("key", false)).toThrow("already sent at 2026-12-01T10:00:00.000Z");

    now += REPEAT_WINDOW_MS;
    expect(() => journal.begin("key", false)).not.toThrow();
  });

  it("asks to read the chat first after an unknown result", () => {
    const journal = new SendJournal();
    journal.begin("key", false);
    journal.finish("key", "unknown");

    expect(() => journal.begin("key", false)).toThrow("Read the chat first");
  });

  it("refuses a send that is still in progress", () => {
    const journal = new SendJournal();
    journal.begin("key", false);

    expect(() => journal.begin("key", false)).toThrow("already sent");
    expect(journal.statusOf("key")).toBe("sending");
  });

  it("sends again on purpose, and records the new send", () => {
    let now = 0;
    const journal = new SendJournal(() => now);
    journal.begin("key", false);
    journal.finish("key", "unknown");

    now = 1_000;
    journal.begin("key", true);
    expect(journal.statusOf("key")).toBe("sending");
    journal.finish("key", "sent");
    expect(journal.statusOf("key")).toBe("sent");
  });

  it("ignores the end of a send that it does not know, and keeps at most a thousand", () => {
    const journal = new SendJournal();
    journal.finish("unknown key", "sent");
    expect(journal.statusOf("unknown key")).toBeUndefined();

    for (let index = 0; index < 1_100; index += 1) {
      journal.begin(`key ${index}`, false);
    }
    expect(journal.statusOf("key 0")).toBeUndefined();
    expect(journal.statusOf("key 1099")).toBe("sending");
  });
});
