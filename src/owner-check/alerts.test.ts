import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger } from "../logging/logger.js";
import type { Webhook } from "../webhooks/webhook-store.js";
import {
  createDisableHandler,
  DISABLE_LINK_LIFETIME_MS,
  DisableLinks,
  OwnerAlerts,
} from "./alerts.js";
import type { SelfChat, SelfChatMessenger } from "./self-chat.js";

const WEBHOOK = {
  id: "wh_1",
  accountId: "acc_2",
  name: "Orders",
  url: "https://api.example.com/hook",
  allChats: false,
  chats: [{ id: "1@c.us", name: null }],
} as unknown as Webhook;

function setup(accounts: SelfChat[]) {
  let logs = "";
  const sent: Array<{ accountId: string; heading: string; text: string }> = [];
  let fail = false;
  const messenger = {
    reachable: () => accounts,
    send: async (accountId: string, heading: string, text: string) => {
      if (fail) {
        throw new Error("refused");
      }
      sent.push({ accountId, heading, text });
      return "id";
    },
  } as unknown as SelfChatMessenger;
  const links = new DisableLinks();
  const alerts = new OwnerAlerts({
    messenger,
    links,
    publicUrl: new URL("https://wa.example"),
    logger: createLogger({
      write: (line: string) => {
        logs += line;
        return true;
      },
    }),
    now: () => Date.parse("2026-12-04T09:45:00Z"),
  });
  return {
    alerts,
    links,
    sent,
    logs: () => logs,
    fail: () => {
      fail = true;
    },
  };
}

const account = (accountId: string): SelfChat => ({ accountId, name: accountId, masked: "x" });

describe("owner alerts", () => {
  it("goes to the PIN's account, then the webhook's, then any reachable one", async () => {
    const both = setup([account("acc_1"), account("acc_2")]);
    await both.alerts.webhookChanged({
      kind: "added",
      webhook: WEBHOOK,
      accountName: "Work",
      pinAccountId: "acc_1",
    });
    await both.alerts.webhookChanged({
      kind: "changed",
      webhook: WEBHOOK,
      accountName: "Work",
      pinAccountId: undefined,
    });
    expect(both.sent.map((item) => item.accountId)).toEqual(["acc_1", "acc_2"]);
    expect(both.sent[0]?.heading).toBe("alert");
    expect(both.sent[0]?.text).toBe(
      `Webhook added on *Work*: "Orders" → host api.example.com, chats: 1 chosen. At 09:45 UTC.\nTo pause it at once: ${/https:\/\/wa\.example\/disable\/[\w-]{43}/.exec(both.sent[0]?.text ?? "")?.[0]}`,
    );

    const other = setup([account("acc_9")]);
    await other.alerts.webhookChanged({
      kind: "deleted",
      webhook: WEBHOOK,
      accountName: "Work",
      pinAccountId: undefined,
    });
    expect(other.sent[0]?.accountId).toBe("acc_9");
    expect(other.sent[0]?.text).toContain("It no longer receives messages.");
    expect(other.sent[0]?.text).not.toContain("/disable/");
  });

  it("only logs when no account can get it, or sending fails", async () => {
    const none = setup([]);
    await none.alerts.clientApproved({
      clientId: "c1",
      clientName: "App",
      redirectHost: "app.example",
      grant: { accounts: "all", level: "read", manage: true, defaultAccount: null },
      pinAccountId: undefined,
    });
    expect(none.logs()).toContain("owner_alert.no_account");

    const failing = setup([account("acc_1")]);
    failing.fail();
    await failing.alerts.clientApproved({
      clientId: "c1",
      clientName: "App",
      redirectHost: "app.example",
      grant: { accounts: ["acc_1"], level: "write", manage: false, defaultAccount: "acc_1" },
      pinAccountId: undefined,
    });
    expect(failing.logs()).toContain("owner_alert.failed");
  });

  it("lets a Disable link work for 24 hours", () => {
    let now = 0;
    const links = new DisableLinks(() => now);
    const token = links.create({ kind: "client", clientId: "c1", name: "App" });

    expect(links.resolve("short")).toBeUndefined();
    expect(links.resolve(token)).toMatchObject({ kind: "client" });
    now += DISABLE_LINK_LIFETIME_MS;
    expect(links.resolve(token)).toBeUndefined();
  });
});

describe("disable page", () => {
  let server: Server | undefined;

  afterEach(async () => {
    await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
    server = undefined;
  });

  async function serve(pauseWebhook: (id: string) => boolean) {
    const links = new DisableLinks();
    const handler = createDisableHandler({
      links,
      pauseWebhook,
      revokeClient: () => undefined,
      logger: createLogger({ write: () => true }),
    });
    server = createServer((request, response) => {
      void handler(request.url?.slice(1) ?? "", request, response);
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const call = (token: string, method: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const outgoing = httpRequest(
          { host: "127.0.0.1", port, path: `/${token}`, method },
          (incoming) => {
            let body = "";
            incoming.on("data", (chunk) => {
              body += chunk;
            });
            incoming.on("end", () => resolve({ status: incoming.statusCode ?? 0, body }));
          },
        );
        outgoing.on("error", reject);
        outgoing.end();
      });
    return { links, call };
  }

  it("shows nothing for HEAD, refuses other methods, and says when the webhook is gone", async () => {
    const { links, call } = await serve(() => false);
    const token = links.create({ kind: "webhook", webhookId: "wh_1", name: "Orders" });

    expect(await call(token, "HEAD")).toEqual({ status: 200, body: "" });
    expect((await call(token, "PUT")).status).toBe(405);
    expect((await call(token, "POST")).body).toContain("no longer exists");
    expect((await call(token, "GET")).status).toBe(404);
  });
});
