import { describe, expect, it } from "vitest";
import { LINK_LIFETIME_MS, MediaLinks, TOKEN_PATTERN } from "./media-links.js";

const TARGET = { accountId: "acc_1", messageId: "false_1@c.us_A" };

describe("MediaLinks", () => {
  it("creates an unguessable token that names nothing", () => {
    const links = new MediaLinks();

    const { token } = links.create(TARGET);

    expect(token).toMatch(TOKEN_PATTERN);
    expect(token).not.toContain("acc_1");
    expect(links.create(TARGET).token).not.toBe(token);
  });

  it("resolves a token until it expires, and then forgets it", () => {
    let now = 1_000;
    const links = new MediaLinks(() => now);
    const { token, expiresAt } = links.create(TARGET);

    expect(expiresAt.getTime()).toBe(1_000 + LINK_LIFETIME_MS);
    now += LINK_LIFETIME_MS - 1;
    expect(links.resolve(token)).toEqual(TARGET);
    now += 1;
    expect(links.resolve(token)).toBeUndefined();
    expect(links.size).toBe(0);
  });

  it("returns nothing for an unknown token", () => {
    expect(new MediaLinks().resolve("x".repeat(43))).toBeUndefined();
  });

  it("drops expired links and keeps at most a thousand", () => {
    let now = 0;
    const links = new MediaLinks(() => now);
    const first = links.create(TARGET).token;
    now = LINK_LIFETIME_MS;
    links.create(TARGET);
    expect(links.resolve(first)).toBeUndefined();

    for (let index = 0; index < 1_100; index += 1) {
      links.create(TARGET);
    }
    expect(links.size).toBe(1_000);
  });
});
