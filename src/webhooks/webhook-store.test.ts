import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DATABASE_FILE,
  FAILED_DELIVERIES_TO_DISABLE,
  KEEP_FINISHED_MS,
  KEEP_FINISHED_PER_WEBHOOK,
  MAX_PENDING_PER_WEBHOOK,
  WebhookStore,
} from "./webhook-store.js";

const SETTINGS = {
  accountId: "acc_0123456789abcdef",
  name: "Orders",
  url: "https://example.com/hook",
  allChats: false,
  chats: [
    { id: "923001234567@c.us", name: "Ali" },
    { id: "1203630@g.us", name: null },
  ],
  headers: [["Authorization", "Bearer receiver-token"]] as const,
  secret: "my own signing secret",
};

describe("WebhookStore", () => {
  let directory: string;
  let now: number;
  let store: WebhookStore;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "wa-mcp-webhooks-"));
    now = Date.UTC(2026, 11, 1, 10);
    const opened = WebhookStore.open(directory, () => now);
    expect(opened.kind).toBe("opened");
    store = opened.store;
  });

  afterEach(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("creates a webhook whose header values and secret only the sender reads", async () => {
    const webhook = store.create(SETTINGS);

    expect(webhook).toMatchObject({
      accountId: SETTINGS.accountId,
      name: "Orders",
      allChats: false,
      chats: SETTINGS.chats,
      headerNames: ["Authorization"],
      signed: true,
      enabled: true,
      disabledReason: null,
      failedDeliveries: 0,
      createdAt: "2026-12-01T10:00:00.000Z",
    });
    expect(webhook.id).toMatch(/^whk_[0-9a-f]{16}$/);
    expect(JSON.stringify(webhook)).not.toContain("receiver-token");
    expect(JSON.stringify(webhook)).not.toContain(SETTINGS.secret);
    expect(store.credentialsOf(webhook.id)).toEqual({
      headers: [["Authorization", "Bearer receiver-token"]],
      secret: SETTINGS.secret,
    });
    expect(store.credentialsOf("whk_0000000000000000")).toBeUndefined();
    for (const suffix of ["", "-wal", "-shm"]) {
      expect((await stat(join(directory, DATABASE_FILE + suffix))).mode & 0o777).toBe(0o600);
    }
  });

  it("creates a webhook without chats, headers or secret, and chooses its chats later", () => {
    const webhook = store.create({ ...SETTINGS, chats: [], headers: [], secret: null });
    expect(webhook).toMatchObject({ chats: [], headerNames: [], signed: false });

    const added = store.changeChats(webhook.id, {
      add: [
        { id: "1@c.us", name: "Ali" },
        { id: "2@c.us", name: null },
      ],
    });
    expect(added?.chats).toEqual([
      { id: "1@c.us", name: "Ali" },
      { id: "2@c.us", name: null },
    ]);
    // Adding again keeps a known name, and removing leaves the others.
    store.changeChats(webhook.id, { add: [{ id: "1@c.us", name: null }], remove: ["2@c.us"] });
    expect(store.get(webhook.id)?.chats).toEqual([{ id: "1@c.us", name: "Ali" }]);
    expect(store.changeChats(webhook.id, { allChats: true })?.allChats).toBe(true);
    expect(store.changeChats("whk_0000000000000000", { allChats: true })).toBeUndefined();
  });

  it("keeps webhooks and waiting deliveries after it is opened again", () => {
    const webhook = store.create(SETTINGS);
    const delivery = store.enqueue(webhook.id, "message.received", "{}");
    store.close();

    store = WebhookStore.open(directory, () => now).store;

    expect(store.get(webhook.id)?.chats).toHaveLength(2);
    expect(store.due(10).map(({ id }) => id)).toEqual([delivery]);
  });

  it("lists all webhooks or those of one account, and only the enabled ones for messages", () => {
    const first = store.create(SETTINGS);
    const other = store.create({ ...SETTINGS, accountId: "acc_ffffffffffffffff" });
    store.setEnabled(first.id, false);

    expect(store.list().map(({ id }) => id)).toEqual([first.id, other.id]);
    expect(store.list(SETTINGS.accountId).map(({ id }) => id)).toEqual([first.id]);
    expect(store.enabledFor(SETTINGS.accountId)).toEqual([]);
    expect(store.enabledFor("acc_ffffffffffffffff").map(({ id }) => id)).toEqual([other.id]);
  });

  it("changes the settings, keeps what is not named, and cancels deliveries for old credentials", () => {
    const webhook = store.create(SETTINGS);
    const waiting = store.enqueue(webhook.id, "message.received", "{}");

    const renamed = store.update(webhook.id, { name: "Sales", url: SETTINGS.url, allChats: true });
    expect(renamed).toMatchObject({ name: "Sales", allChats: true, chats: SETTINGS.chats });
    expect(store.credentialsOf(webhook.id)?.secret).toBe(SETTINGS.secret);
    expect(store.pendingCount(webhook.id)).toBe(1);

    const changed = store.update(webhook.id, {
      name: "Sales",
      url: SETTINGS.url,
      headers: [],
      secret: null,
      chats: [],
    });
    expect(changed).toMatchObject({ headerNames: [], signed: false, chats: [] });
    expect(store.deliveries(webhook.id, 10)).toMatchObject([{ id: waiting, state: "canceled" }]);

    store.enqueue(webhook.id, "message.received", "{}");
    store.update(webhook.id, { name: "Sales", url: "https://example.org/new" });
    expect(store.pendingCount(webhook.id)).toBe(0);
    expect(store.update("whk_0000000000000000", { name: "x", url: SETTINGS.url })).toBeUndefined();
  });

  it("deletes a webhook with its chats and deliveries, also for a removed account", () => {
    const first = store.create(SETTINGS);
    store.enqueue(first.id, "message.received", "{}");
    const second = store.create(SETTINGS);

    expect(store.delete(first.id)).toBe(true);
    expect(store.delete(first.id)).toBe(false);
    expect(store.get(first.id)).toBeUndefined();
    expect(store.due(10)).toEqual([]);
    expect(store.deleteForAccount(SETTINGS.accountId)).toBe(1);
    expect(store.get(second.id)).toBeUndefined();
  });

  it("pauses a webhook, which cancels its waiting deliveries, and resumes it without old failures", () => {
    const webhook = store.create(SETTINGS);
    store.enqueue(webhook.id, "message.received", "{}");

    expect(store.setEnabled(webhook.id, false)).toMatchObject({
      enabled: false,
      disabledReason: "paused",
    });
    expect(store.pendingCount(webhook.id)).toBe(0);
    expect(store.nextDueAt()).toBeUndefined();
    expect(store.setEnabled(webhook.id, true)).toMatchObject({
      enabled: true,
      disabledReason: null,
    });
    expect(store.setEnabled("whk_0000000000000000", true)).toBeUndefined();
  });

  it("hands out only the oldest waiting delivery of each webhook, leaving out busy ones", () => {
    const first = store.create(SETTINGS);
    const second = store.create(SETTINGS);
    const one = store.enqueue(first.id, "message.received", '{"n":1}') ?? "";
    now += 1;
    const two = store.enqueue(first.id, "message.received", '{"n":2}');
    const other = store.enqueue(second.id, "message.received", '{"n":3}');

    expect(store.due(10)).toMatchObject([
      { id: one, payload: '{"n":1}', accountId: SETTINGS.accountId, attempts: 0 },
      { id: other },
    ]);
    expect(store.due(10, new Set([first.id])).map(({ id }) => id)).toEqual([other]);

    // A delivery that waits for its retry holds back the later ones of its webhook.
    store.recordRetry(one, 500, "status", now + 5_000);
    expect(store.due(10).map(({ id }) => id)).toEqual([other]);
    expect(store.nextDueAt()).toBe(now);
    store.recordSuccess(other ?? "", 200);
    expect(store.nextDueAt()).toBe(now + 5_000);

    store.recordSuccess(one, 200);
    expect(store.due(10).map(({ id }) => id)).toEqual([two]);
  });

  it("waits for a retry, and drops the content of a finished delivery", () => {
    const webhook = store.create(SETTINGS);
    const id = store.enqueue(webhook.id, "message.received", "{}") ?? "";

    store.recordRetry(id, 500, "status", now + 5_000);
    expect(store.due(10)).toEqual([]);
    expect(store.nextDueAt()).toBe(now + 5_000);
    expect(store.deliveries(webhook.id, 10)).toMatchObject([
      {
        state: "pending",
        attempts: 1,
        lastStatus: 500,
        lastError: "status",
        nextAttemptAt: "2026-12-01T10:00:05.000Z",
        finishedAt: null,
      },
    ]);

    now += 5_000;
    store.recordSuccess(id, 204);
    expect(store.deliveries(webhook.id, 10)).toMatchObject([
      { state: "delivered", attempts: 2, lastStatus: 204, lastError: null, nextAttemptAt: null },
    ]);
    expect(store.pendingCount(webhook.id)).toBe(0);
    // A delivery finishes only once.
    store.recordSuccess(id, 200);
    expect(store.recordFailure(id, 500, "status")).toBe(false);
    expect(store.deliveries(webhook.id, 10)[0]?.attempts).toBe(2);
  });

  it("turns a webhook off after too many failed deliveries in a row, and a success resets the count", () => {
    const webhook = store.create(SETTINGS);
    const fail = () =>
      store.recordFailure(
        store.enqueue(webhook.id, "message.received", "{}") ?? "",
        null,
        "timeout",
      );

    for (let index = 1; index < FAILED_DELIVERIES_TO_DISABLE; index += 1) {
      expect(fail()).toBe(false);
    }
    store.recordSuccess(store.enqueue(webhook.id, "message.received", "{}") ?? "", 200);
    expect(store.get(webhook.id)?.failedDeliveries).toBe(0);

    for (let index = 1; index < FAILED_DELIVERIES_TO_DISABLE; index += 1) {
      fail();
    }
    const waiting = store.enqueue(webhook.id, "message.received", "{}");
    expect(fail()).toBe(true);
    expect(store.get(webhook.id)).toMatchObject({ enabled: false, disabledReason: "failing" });
    expect(store.deliveries(webhook.id, 100).find(({ id }) => id === waiting)?.state).toBe(
      "canceled",
    );
  });

  it("refuses new events when too many wait", () => {
    const webhook = store.create(SETTINGS);
    for (let index = 0; index < MAX_PENDING_PER_WEBHOOK; index += 1) {
      store.enqueue(webhook.id, "message.received", "{}");
    }

    expect(store.enqueue(webhook.id, "message.received", "{}")).toBeUndefined();
  });

  it("drops old finished deliveries and keeps a bounded number for each webhook", () => {
    const webhook = store.create(SETTINGS);
    const old = store.enqueue(webhook.id, "message.received", "{}") ?? "";
    store.recordSuccess(old, 200);
    now += KEEP_FINISHED_MS + 1;
    const waiting = store.enqueue(webhook.id, "message.received", "{}");

    expect(store.prune()).toBe(1);
    for (let index = 0; index < KEEP_FINISHED_PER_WEBHOOK + 3; index += 1) {
      now += 1;
      store.recordSuccess(store.enqueue(webhook.id, "message.received", "{}") ?? "", 200);
    }
    expect(store.prune()).toBe(3);
    expect(store.deliveries(webhook.id, 1_000)).toHaveLength(KEEP_FINISHED_PER_WEBHOOK + 1);
    expect(store.deliveries(webhook.id, 1_000).some(({ id }) => id === waiting)).toBe(true);
  });

  it("moves a damaged database aside and starts a new one", async () => {
    store.close();
    await writeFile(join(directory, DATABASE_FILE), "this is not a database".repeat(100));

    const opened = WebhookStore.open(directory, () => now);
    store = opened.store;

    expect(opened.kind).toBe("damaged");
    const movedTo = opened.kind === "damaged" ? opened.movedTo : "";
    expect(movedTo).toBe(`${DATABASE_FILE}.damaged-2026-12-01T10-00-00.000Z`);
    expect(await readdir(directory)).toContain(movedTo);
    expect(store.list()).toEqual([]);
  });
});
