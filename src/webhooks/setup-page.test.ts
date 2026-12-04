import { describe, expect, it } from "vitest";
import { savedPage } from "./setup-page.js";
import type { Webhook } from "./webhook-store.js";

const webhook = (chats: number): Webhook => ({
  id: "whk_0123456789abcdef",
  accountId: "acc_1",
  name: "Orders",
  url: "https://example.com/hook",
  allChats: false,
  chats: Array.from({ length: chats }, (_, index) => ({ id: `${index}@c.us`, name: null })),
  headerNames: [],
  signed: false,
  enabled: true,
  disabledReason: null,
  failedDeliveries: 0,
  createdAt: "2026-12-05T00:00:00.000Z",
  updatedAt: "2026-12-05T00:00:00.000Z",
});

describe("the page after saving a webhook", () => {
  it("counts one chosen chat in the singular, and more in the plural", () => {
    expect(savedPage(webhook(1), true)).toContain("<dd>1 chosen chat</dd>");
    expect(savedPage(webhook(2), true)).toContain("<dd>2 chosen chats</dd>");
  });
});
