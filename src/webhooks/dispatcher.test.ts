import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReceivedMessage } from "../accounts/session.js";
import { createLogger } from "../logging/logger.js";
import { message } from "../testing/fake-whatsapp.js";
import { WebhookDispatcher } from "./dispatcher.js";
import { sign } from "./signature.js";
import {
  FAILED_DELIVERIES_TO_DISABLE,
  MAX_PENDING_PER_WEBHOOK,
  WebhookStore,
} from "./webhook-store.js";

/**
 * Waits for deliveries over real HTTP and real timers, which take longer when every test file
 * runs at once (#99).
 */
function eventually<T>(check: () => T | Promise<T>): Promise<T> {
  return vi.waitFor(check, { timeout: 5_000, interval: 20 });
}

const ACCOUNT = "acc_0123456789abcdef";

interface Seen {
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

function received(chatId: string, aliases: readonly string[] = [chatId]): ReceivedMessage {
  return { message: message(chatId, 1, "Hello"), chatIds: async () => aliases };
}

describe("WebhookDispatcher", () => {
  let directory: string;
  let store: WebhookStore;
  let server: Server;
  let url: string;
  let seen: Seen[];
  let statuses: number[];
  let logs: string;
  let dispatcher: WebhookDispatcher;

  const logger = createLogger({
    write: (line: string) => {
      logs += line;
      return true;
    },
  });

  function newDispatcher(retryDelaysMs: readonly number[] = [10, 20]): WebhookDispatcher {
    return new WebhookDispatcher({
      store,
      logger,
      allowLocal: true,
      retryDelaysMs,
      // Long enough that no call times out while a loaded machine opens the others (#99).
      timeoutMs: 5_000,
    });
  }

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "wa-mcp-dispatch-"));
    store = WebhookStore.open(directory).store;
    seen = [];
    statuses = [];
    logs = "";
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        seen.push({ headers: request.headers, body });
        response.writeHead(statuses.shift() ?? 200).end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    dispatcher = newDispatcher();
    dispatcher.start();
  });

  afterEach(async () => {
    await dispatcher.stop();
    store.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";

  function webhook(
    settings: { allChats?: boolean; chats?: string[]; secret?: string | null } = {},
  ) {
    const secret = settings.secret === undefined ? SECRET : settings.secret;
    const created = store.create({
      accountId: ACCOUNT,
      name: "Orders",
      url,
      allChats: settings.allChats ?? false,
      chats: (settings.chats ?? ["923001234567@c.us"]).map((id) => ({ id, name: null })),
      headers: [["Authorization", "Bearer receiver-token"]],
      secret,
    });
    return { webhook: created, secret: secret ?? "" };
  }

  it("delivers a message of a chosen chat, signed for the receiver", async () => {
    const { webhook: created, secret } = webhook();

    dispatcher.receive(ACCOUNT, received("923001234567@c.us"));

    await eventually(() => expect(seen).toHaveLength(1));
    const [{ headers, body }] = seen as [Seen];
    const id = String(headers["webhook-id"]);
    expect(id).toMatch(/^msg_[0-9a-f]{24}$/);
    expect(headers["webhook-signature"]).toBe(
      sign(secret, id, Number(headers["webhook-timestamp"]), body),
    );
    expect(headers["authorization"]).toBe("Bearer receiver-token");
    expect(JSON.parse(body)).toMatchObject({
      type: "message.received",
      data: {
        webhook_id: created.id,
        account_id: ACCOUNT,
        chat_id: "923001234567@c.us",
        sender_id: "923001234567@c.us",
        message_id: "false_923001234567@c.us_1",
        is_group: false,
        sent_at: "2026-12-01T10:00:01.000Z",
      },
    });
    // Only IDs: the text stays in WhatsApp until the owner's system reads it through MCP.
    expect(body).not.toContain("Hello");
    await eventually(() =>
      expect(store.deliveries(created.id, 10)).toMatchObject([
        { state: "delivered", lastStatus: 200 },
      ]),
    );
    expect(logs).toContain("webhook.delivered");
    expect(logs).not.toContain("Hello");
    expect(logs).not.toContain(url);
  });

  it("sends unsigned deliveries without a secret, still with an ID and the owner's headers", async () => {
    webhook({ allChats: true, secret: null });

    dispatcher.receive(ACCOUNT, received("1@c.us"));

    await eventually(() => expect(seen).toHaveLength(1));
    expect(seen[0]?.headers["webhook-signature"]).toBeUndefined();
    expect(seen[0]?.headers["webhook-id"]).toMatch(/^msg_/);
    expect(seen[0]?.headers["authorization"]).toBe("Bearer receiver-token");
  });

  it("matches a chat chosen by one ID when the message names it by another", async () => {
    webhook({ chats: ["923001234567@c.us"] });

    dispatcher.receive(ACCOUNT, received("555@lid", ["555@lid", "923001234567@c.us"]));

    await eventually(() => expect(seen).toHaveLength(1));
  });

  it("sends nothing for other chats, other accounts or a paused webhook", async () => {
    const chosen = webhook();
    webhook({ allChats: true });
    store.setEnabled(chosen.webhook.id, false);
    const lookup = vi.fn(async () => ["1@c.us"]);

    dispatcher.receive(ACCOUNT, { message: message("1@c.us", 1), chatIds: lookup });
    dispatcher.receive("acc_ffffffffffffffff", received("923001234567@c.us"));

    await eventually(() => expect(seen).toHaveLength(1));
    // Only the paused webhook watches chosen chats, and it is not asked.
    expect(lookup).not.toHaveBeenCalled();
    expect(JSON.parse(seen[0]?.body ?? "{}").data.chat_id).toBe("1@c.us");
  });

  it("asks for the other IDs of a chat only once for several webhooks", async () => {
    webhook({ chats: ["2@c.us"] });
    webhook({ chats: ["3@c.us"] });
    const lookup = vi.fn(async () => ["1@c.us"]);

    dispatcher.receive(ACCOUNT, { message: message("1@c.us", 1), chatIds: lookup });

    await eventually(() => expect(lookup).toHaveBeenCalledOnce());
    expect(seen).toEqual([]);
  });

  it("names the group and the member who wrote, without the file of a message", async () => {
    webhook({ allChats: true });

    dispatcher.receive(ACCOUNT, {
      message: {
        ...message("1203630@g.us", 1),
        from: "923001234567@c.us",
        hasMedia: true,
        type: "image",
      },
      chatIds: async () => ["1203630@g.us"],
    });

    await eventually(() => expect(seen).toHaveLength(1));
    const { data } = JSON.parse(seen[0]?.body ?? "{}");
    expect(data).toMatchObject({
      chat_id: "1203630@g.us",
      sender_id: "923001234567@c.us",
      is_group: true,
    });
    expect(Object.keys(data).sort()).toEqual([
      "account_id",
      "chat_id",
      "is_group",
      "message_id",
      "sender_id",
      "sent_at",
      "webhook_id",
    ]);
  });

  it("tries again with the same ID after a failure, and finishes after a success", async () => {
    const { webhook: created } = webhook({ allChats: true });
    statuses = [500, 503];

    dispatcher.receive(ACCOUNT, received("1@c.us"));

    await eventually(() =>
      expect(store.deliveries(created.id, 10)).toMatchObject([
        { state: "delivered", attempts: 3, lastStatus: 200 },
      ]),
    );
    expect(new Set(seen.map(({ headers }) => headers["webhook-id"])).size).toBe(1);
    expect(logs).toContain("webhook.delivery_retry");
  });

  it("reports messages that arrive together at the same time, each retried on its own", async () => {
    webhook({ allChats: true });
    // The receiver answers only once all five calls are open, so they must arrive together.
    const waiting: Array<() => void> = [];
    server.removeAllListeners("request");
    server.on("request", (request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        seen.push({ headers: request.headers, body });
        const status = seen.length === 1 ? 500 : 200;
        if (seen.length > 5) {
          response.writeHead(status).end();
          return;
        }
        waiting.push(() => response.writeHead(status).end());
        if (waiting.length === 5) {
          for (const answer of waiting.splice(0)) {
            answer();
          }
        }
      });
    });

    for (const number of [1, 2, 3, 4, 5]) {
      dispatcher.receive(ACCOUNT, {
        message: message("1@c.us", number),
        chatIds: async () => ["1@c.us"],
      });
    }

    await eventually(() => expect(seen).toHaveLength(6));
    const ids = seen.map(({ body }) => JSON.parse(body).data.message_id);
    expect(new Set(ids.slice(0, 5)).size).toBe(5);
    // The one that failed came again on its own.
    expect(ids[5]).toBe(ids[0]);
  });

  it("fails a delivery after the last try, and turns off a webhook that keeps failing", async () => {
    await dispatcher.stop();
    dispatcher = newDispatcher([]);
    dispatcher.start();
    const { webhook: created } = webhook({ allChats: true });
    statuses = Array.from({ length: FAILED_DELIVERIES_TO_DISABLE }, () => 500);

    for (let index = 0; index < FAILED_DELIVERIES_TO_DISABLE; index += 1) {
      dispatcher.receive(ACCOUNT, received("1@c.us"));
      await eventually(() => expect(seen).toHaveLength(index + 1));
      await eventually(() => expect(store.pendingCount(created.id)).toBe(0));
    }

    await eventually(() =>
      expect(store.get(created.id)).toMatchObject({ enabled: false, disabledReason: "failing" }),
    );
    expect(logs).toContain("webhook.delivery_failed");
    expect(logs).toContain("webhook.disabled");
    dispatcher.receive(ACCOUNT, received("1@c.us"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen).toHaveLength(FAILED_DELIVERIES_TO_DISABLE);
  });

  it("sends what waited from before a restart", async () => {
    await dispatcher.stop();
    const { webhook: created } = webhook({ allChats: true });
    store.enqueue(
      created.id,
      "message.received",
      JSON.stringify({ type: "message.received", data: {} }),
    );
    dispatcher.receive(ACCOUNT, received("1@c.us"));

    dispatcher = newDispatcher();
    dispatcher.start();

    await eventually(() => expect(seen).toHaveLength(1));
  });

  function neverAnswer(): void {
    server.removeAllListeners("request");
    server.on("request", (_request, response) => {
      seen.push({ headers: {}, body: "" });
      // Never answers, so the delivery stays in progress.
      void response;
    });
  }

  it("stops a delivery in progress when it stops, and keeps it waiting", async () => {
    const { webhook: created } = webhook({ allChats: true });
    neverAnswer();

    dispatcher.receive(ACCOUNT, received("1@c.us"));
    await eventually(() => expect(seen).toHaveLength(1));
    await dispatcher.stop();

    expect(store.deliveries(created.id, 10)).toMatchObject([{ state: "pending", attempts: 0 }]);
  });

  it("refuses new events for a webhook with too many waiting", async () => {
    const { webhook: created } = webhook({ allChats: true });
    neverAnswer();
    for (let index = 0; index < MAX_PENDING_PER_WEBHOOK; index += 1) {
      store.enqueue(created.id, "message.received", "{}");
    }

    dispatcher.receive(ACCOUNT, received("1@c.us"));

    await eventually(() => expect(logs).toContain("webhook.queue_full"));
    expect(store.pendingCount(created.id)).toBe(MAX_PENDING_PER_WEBHOOK);
  });

  it("reports a failed lookup without stopping", async () => {
    webhook();

    dispatcher.receive(ACCOUNT, {
      message: message("1@c.us", 1),
      chatIds: async () => {
        throw new Error("lookup");
      },
    });

    await eventually(() => expect(logs).toContain("webhook.receive_failed"));
  });

  it("sends a test event at once and reports the answer", async () => {
    const { webhook: created } = webhook();
    store.setEnabled(created.id, false);
    statuses = [404];

    expect(await dispatcher.test(created)).toMatchObject({
      ok: false,
      status: 404,
      error: "status",
    });
    expect(await dispatcher.test(created)).toMatchObject({ ok: true, status: 200, error: null });
    expect(JSON.parse(seen[0]?.body ?? "{}")).toMatchObject({
      type: "webhook.test",
      data: { webhook_id: created.id, account_id: ACCOUNT },
    });
    expect(store.deliveries(created.id, 10)).toEqual([]);
  });

  it("reports a test to an endpoint that cannot be reached, or a deleted webhook", async () => {
    const { webhook: created } = webhook();
    const unreachable = { ...created, url: "http://127.0.0.1:1/hook" };

    expect(await dispatcher.test(unreachable)).toMatchObject({
      ok: false,
      status: null,
      error: "connection_failed",
    });
    store.delete(created.id);
    expect(await dispatcher.test(created)).toMatchObject({ ok: false, error: "deleted" });
  });

  it("ignores messages before it starts", async () => {
    await dispatcher.stop();
    webhook({ allChats: true });

    dispatcher.receive(ACCOUNT, received("1@c.us"));
    dispatcher.wake();

    expect(store.due(10)).toEqual([]);
  });
});
