import { describe, expect, it } from "vitest";
import { ATTEMPTS_PER_LINK, SETUP_LINK_LIFETIME_MS, SetupLinks } from "./setup-links.js";

describe("SetupLinks", () => {
  it("gives each request its own unguessable link for an account and a webhook", () => {
    const links = new SetupLinks();

    const first = links.create("acc_1", undefined);
    const second = links.create("acc_1", "whk_1");

    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second.token).not.toBe(first.token);
    expect(links.resolve(first.token)).toMatchObject({ accountId: "acc_1", webhookId: undefined });
    expect(links.resolve(second.token)).toMatchObject({ accountId: "acc_1", webhookId: "whk_1" });
  });

  it("stops a link when it expires", () => {
    let now = 0;
    const links = new SetupLinks(() => now);
    const { token, expiresAt } = links.create("acc_1", undefined);

    expect(expiresAt.getTime()).toBe(SETUP_LINK_LIFETIME_MS);
    now = SETUP_LINK_LIFETIME_MS;
    expect(links.resolve(token)).toBeUndefined();
    expect(links.size).toBe(0);
  });

  it("refuses a token of another form, a used link and an unknown one", () => {
    const links = new SetupLinks();
    const { token } = links.create("acc_1", undefined);

    expect(links.resolve("../../etc/passwd")).toBeUndefined();
    expect(links.resolve("a".repeat(43))).toBeUndefined();
    links.revoke(token);
    expect(links.resolve(token)).toBeUndefined();
  });

  it("stops a link after too many wrong passwords", () => {
    const links = new SetupLinks();
    const { token } = links.create("acc_1", undefined);

    for (let left = ATTEMPTS_PER_LINK - 1; left > 0; left -= 1) {
      expect(links.countWrongPassword(token)).toBe(left);
    }
    expect(links.countWrongPassword(token)).toBe(0);
    expect(links.resolve(token)).toBeUndefined();
    expect(links.countWrongPassword(token)).toBe(0);
  });

  it("keeps a bounded number of links, dropping expired ones first and then the oldest", () => {
    let now = 0;
    const links = new SetupLinks(() => now);
    const expired = links.create("acc_old", undefined);
    now = SETUP_LINK_LIFETIME_MS;
    const tokens = Array.from({ length: 100 }, () => links.create("acc_1", undefined).token);

    expect(links.resolve(expired.token)).toBeUndefined();
    expect(links.size).toBe(100);
    links.create("acc_1", undefined);
    expect(links.size).toBe(100);
    expect(links.resolve(tokens[0] ?? "")).toBeUndefined();
    expect(links.resolve(tokens[1] ?? "")).toBeDefined();
  });
});
