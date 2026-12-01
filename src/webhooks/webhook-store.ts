import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

/** The database of webhooks, next to the accounts on the data volume. */
export const DATABASE_FILE = "webhooks.db";

/** New events for a webhook are refused beyond this many waiting ones, so the disk stays bounded. */
export const MAX_PENDING_PER_WEBHOOK = 1_000;

/** Finished deliveries are kept this long, for the owner to see what happened. */
export const KEEP_FINISHED_MS = 7 * 24 * 60 * 60 * 1000;

/** At most this many finished deliveries are kept for each webhook. */
export const KEEP_FINISHED_PER_WEBHOOK = 100;

/** After this many failed deliveries in a row, the webhook is turned off. */
export const FAILED_DELIVERIES_TO_DISABLE = 5;

/** At most this many chats can be chosen for one webhook. */
export const MAX_CHATS = 500;

/** Why a webhook is off: the owner or a client paused it, or its endpoint kept failing. */
export type DisabledReason = "paused" | "failing";

export interface Webhook {
  readonly id: string;
  readonly accountId: string;
  readonly name: string;
  readonly url: string;
  /** Every chat of the account, or only the chosen ones. */
  readonly allChats: boolean;
  readonly chats: ReadonlyArray<{ readonly id: string; readonly name: string | null }>;
  /** The names of the headers that every delivery carries. Their values stay with the sender. */
  readonly headerNames: readonly string[];
  /** Whether deliveries are signed with a secret that the owner gave. */
  readonly signed: boolean;
  readonly enabled: boolean;
  readonly disabledReason: DisabledReason | null;
  /** Failed deliveries since the last successful one. */
  readonly failedDeliveries: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ChatChoice = { readonly id: string; readonly name: string | null };

/** A header that every delivery of a webhook carries, such as the receiver's own token. */
export type WebhookHeader = readonly [name: string, value: string];

/** What the owner sets on the setup page. */
export interface WebhookSettings {
  readonly accountId: string;
  readonly name: string;
  readonly url: string;
  readonly allChats: boolean;
  readonly chats: readonly ChatChoice[];
  readonly headers: readonly WebhookHeader[];
  /** The owner's own secret for signing, or null for unsigned deliveries. */
  readonly secret: string | null;
}

/** A change on the setup page. A missing field stays as it is. */
export interface WebhookChange {
  readonly name: string;
  readonly url: string;
  readonly allChats?: boolean;
  readonly chats?: readonly ChatChoice[];
  readonly headers?: readonly WebhookHeader[];
  /** A new secret, or null to stop signing. */
  readonly secret?: string | null;
}

/** What only the sender reads: the header values and the secret. */
export interface WebhookCredentials {
  readonly headers: readonly WebhookHeader[];
  readonly secret: string | null;
}

export type DeliveryState = "pending" | "delivered" | "failed" | "canceled";

export interface Delivery {
  readonly id: string;
  readonly webhookId: string;
  readonly eventType: string;
  readonly state: DeliveryState;
  readonly attempts: number;
  /** When the next try is due, for a pending delivery. */
  readonly nextAttemptAt: string | null;
  /** The HTTP status of the last try, or null when no answer came. */
  readonly lastStatus: number | null;
  /** A short code for why the last try failed, such as timeout or status. Never a message. */
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly finishedAt: string | null;
}

/** A delivery that is due, with the event to send. */
export interface DueDelivery {
  readonly id: string;
  readonly webhookId: string;
  readonly accountId: string;
  readonly eventType: string;
  readonly payload: string;
  readonly attempts: number;
  readonly createdAt: number;
}

export type OpenResult =
  | { readonly kind: "opened"; readonly store: WebhookStore }
  /** The damaged database was moved aside, to the named file in the same folder. */
  | { readonly kind: "damaged"; readonly store: WebhookStore; readonly movedTo: string };

/**
 * The versions of the schema, applied in order. A version that shipped is never changed; a
 * change gets a new version at the end.
 */
const MIGRATIONS: readonly string[] = [
  `CREATE TABLE webhooks (
     id TEXT PRIMARY KEY,
     account_id TEXT NOT NULL,
     name TEXT NOT NULL,
     url TEXT NOT NULL,
     secret TEXT,
     headers TEXT NOT NULL DEFAULT '[]',
     all_chats INTEGER NOT NULL CHECK (all_chats IN (0, 1)),
     disabled_reason TEXT CHECK (disabled_reason IN ('paused', 'failing')),
     failed_deliveries INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX webhooks_by_account ON webhooks (account_id);
   CREATE TABLE webhook_chats (
     webhook_id TEXT NOT NULL REFERENCES webhooks (id) ON DELETE CASCADE,
     chat_id TEXT NOT NULL,
     name TEXT,
     PRIMARY KEY (webhook_id, chat_id)
   ) STRICT;
   CREATE TABLE deliveries (
     id TEXT PRIMARY KEY,
     webhook_id TEXT NOT NULL REFERENCES webhooks (id) ON DELETE CASCADE,
     event_type TEXT NOT NULL,
     payload TEXT,
     state TEXT NOT NULL CHECK (state IN ('pending', 'delivered', 'failed', 'canceled')),
     attempts INTEGER NOT NULL DEFAULT 0,
     next_attempt_at INTEGER,
     last_status INTEGER,
     last_error TEXT,
     created_at INTEGER NOT NULL,
     finished_at INTEGER
   ) STRICT;
   CREATE INDEX deliveries_due ON deliveries (state, next_attempt_at);
   CREATE INDEX deliveries_by_webhook ON deliveries (webhook_id, created_at);`,
  // Finds the oldest waiting delivery of a webhook without reading its finished ones.
  "CREATE INDEX deliveries_waiting ON deliveries (webhook_id, state, created_at);",
];

/** The oldest waiting delivery of the webhook of the delivery d. */
const HEAD_OF_QUEUE = `SELECT h.rowid FROM deliveries h
  WHERE h.webhook_id = d.webhook_id AND h.state = 'pending'
  ORDER BY h.created_at, h.rowid LIMIT 1`;

interface WebhookRow {
  readonly id: string;
  readonly account_id: string;
  readonly name: string;
  readonly url: string;
  readonly secret: string | null;
  readonly headers: string;
  readonly all_chats: number;
  readonly disabled_reason: DisabledReason | null;
  readonly failed_deliveries: number;
  readonly created_at: number;
  readonly updated_at: number;
}

interface DeliveryRow {
  readonly id: string;
  readonly webhook_id: string;
  readonly event_type: string;
  readonly state: DeliveryState;
  readonly attempts: number;
  readonly next_attempt_at: number | null;
  readonly last_status: number | null;
  readonly last_error: string | null;
  readonly created_at: number;
  readonly finished_at: number | null;
}

const iso = (time: number): string => new Date(time).toISOString();

/** Reads the stored headers, which only this store writes. */
function parseHeaders(text: string): WebhookHeader[] {
  const parsed: unknown = JSON.parse(text);
  return Array.isArray(parsed)
    ? parsed.filter(
        (entry): entry is [string, string] =>
          Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string",
      )
    : [];
}

/** Applies the missing versions of the schema, each in one transaction. */
function migrate(database: DatabaseSync): void {
  const { user_version: current } = database.prepare("PRAGMA user_version").get() as {
    user_version: number;
  };
  for (let version = current; version < MIGRATIONS.length; version += 1) {
    database.exec("BEGIN");
    try {
      database.exec(MIGRATIONS[version] ?? "");
      database.exec(`PRAGMA user_version = ${version + 1}`);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
}

function openDatabase(path: string): DatabaseSync {
  // SQLite gives its -wal and -shm files the mode of the database, so the file is created
  // private first. An empty file is a valid new database.
  if (!existsSync(path)) {
    writeFileSync(path, "", { mode: 0o600 });
  }
  for (const suffix of ["", "-wal", "-shm"]) {
    if (existsSync(path + suffix)) {
      chmodSync(path + suffix, 0o600);
    }
  }
  const database = new DatabaseSync(path, { timeout: 5_000, enableForeignKeyConstraints: true });
  try {
    // A damaged file opens without an error, and fails at the first read.
    const { quick_check: check } = database.prepare("PRAGMA quick_check").get() as {
      quick_check: string;
    };
    if (check !== "ok") {
      throw new Error("damaged");
    }
    database.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
    migrate(database);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

/**
 * Webhooks, the chats they watch, and their deliveries, in SQLite on the data volume. Node.js
 * has SQLite built in, so it needs no dependency. Message content is kept only until its
 * delivery finishes, and never as a history.
 */
export class WebhookStore {
  readonly #database: DatabaseSync;
  readonly #now: () => number;

  private constructor(database: DatabaseSync, now: () => number) {
    this.#database = database;
    this.#now = now;
  }

  /**
   * Opens the database in the folder, or creates it. A damaged one is moved aside, so that the
   * server keeps working and the owner can still inspect it.
   */
  static open(directory: string, now: () => number = Date.now): OpenResult {
    const path = join(directory, DATABASE_FILE);
    try {
      return { kind: "opened", store: new WebhookStore(openDatabase(path), now) };
    } catch {
      const movedTo = `${DATABASE_FILE}.damaged-${new Date(now()).toISOString().replaceAll(":", "-")}`;
      for (const suffix of ["", "-wal", "-shm"]) {
        if (existsSync(path + suffix)) {
          renameSync(path + suffix, join(directory, movedTo + suffix));
        }
      }
      return { kind: "damaged", store: new WebhookStore(openDatabase(path), now), movedTo };
    }
  }

  close(): void {
    this.#database.close();
  }

  /** Creates a webhook. Its chats may be empty, and chosen later. */
  create(settings: WebhookSettings): Webhook {
    const id = `whk_${randomBytes(8).toString("hex")}`;
    const now = this.#now();
    this.#transaction(() => {
      this.#run(
        `INSERT INTO webhooks (id, account_id, name, url, secret, headers, all_chats, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        settings.accountId,
        settings.name,
        settings.url,
        settings.secret,
        JSON.stringify(settings.headers),
        settings.allChats ? 1 : 0,
        now,
        now,
      );
      // Chosen chats are kept with all chats, so that switching back keeps them.
      this.#setChats(id, settings.chats);
    });
    return this.#require(id);
  }

  /**
   * Changes a webhook on the setup page. Waiting deliveries are canceled when the endpoint, its
   * headers or the secret change, because they were meant for the old ones.
   */
  update(id: string, change: WebhookChange): Webhook | undefined {
    const before = this.get(id);
    if (before === undefined) {
      return undefined;
    }
    this.#transaction(() => {
      this.#run(
        "UPDATE webhooks SET name = ?, url = ?, updated_at = ? WHERE id = ?",
        change.name,
        change.url,
        this.#now(),
        id,
      );
      if (change.headers !== undefined) {
        this.#run(
          "UPDATE webhooks SET headers = ? WHERE id = ?",
          JSON.stringify(change.headers),
          id,
        );
      }
      if (change.secret !== undefined) {
        this.#run("UPDATE webhooks SET secret = ? WHERE id = ?", change.secret, id);
      }
      if (
        before.url !== change.url ||
        change.headers !== undefined ||
        change.secret !== undefined
      ) {
        this.#cancelPending(id);
      }
      if (change.allChats !== undefined) {
        this.#run("UPDATE webhooks SET all_chats = ? WHERE id = ?", change.allChats ? 1 : 0, id);
      }
      if (change.chats !== undefined) {
        this.#setChats(id, change.chats);
      }
    });
    return this.#require(id);
  }

  /**
   * Changes which chats a webhook watches: all of them, or chats added and removed. Clients may
   * do this, because the endpoint stays the one that the owner chose.
   */
  changeChats(
    id: string,
    change: {
      readonly allChats?: boolean;
      readonly add?: readonly ChatChoice[];
      readonly remove?: readonly string[];
    },
  ): Webhook | undefined {
    if (this.get(id) === undefined) {
      return undefined;
    }
    this.#transaction(() => {
      if (change.allChats !== undefined) {
        this.#run("UPDATE webhooks SET all_chats = ? WHERE id = ?", change.allChats ? 1 : 0, id);
      }
      const insert = this.#database.prepare(
        `INSERT INTO webhook_chats (webhook_id, chat_id, name) VALUES (?, ?, ?)
         ON CONFLICT (webhook_id, chat_id) DO UPDATE SET name = coalesce(excluded.name, name)`,
      );
      for (const chat of change.add ?? []) {
        insert.run(id, chat.id, chat.name);
      }
      for (const chatId of change.remove ?? []) {
        this.#run("DELETE FROM webhook_chats WHERE webhook_id = ? AND chat_id = ?", id, chatId);
      }
      this.#run("UPDATE webhooks SET updated_at = ? WHERE id = ?", this.#now(), id);
    });
    return this.#require(id);
  }

  /** Deletes a webhook with its chats and deliveries. */
  delete(id: string): boolean {
    return this.#run("DELETE FROM webhooks WHERE id = ?", id).changes > 0;
  }

  /** Deletes every webhook of an account, when the account is removed. */
  deleteForAccount(accountId: string): number {
    return Number(this.#run("DELETE FROM webhooks WHERE account_id = ?", accountId).changes);
  }

  get(id: string): Webhook | undefined {
    const row = this.#database.prepare("SELECT * FROM webhooks WHERE id = ?").get(id) as
      | WebhookRow
      | undefined;
    return row === undefined ? undefined : this.#toWebhook(row);
  }

  /** The header values and the secret of a webhook. Only the sender reads them. */
  credentialsOf(id: string): WebhookCredentials | undefined {
    const row = this.#database
      .prepare("SELECT secret, headers FROM webhooks WHERE id = ?")
      .get(id) as { secret: string | null; headers: string } | undefined;
    return row === undefined
      ? undefined
      : { secret: row.secret, headers: parseHeaders(row.headers) };
  }

  /** All webhooks, or those of one account, oldest first. */
  list(accountId?: string): readonly Webhook[] {
    const rows = (accountId === undefined
      ? this.#database.prepare("SELECT * FROM webhooks ORDER BY created_at, rowid").all()
      : this.#database
          .prepare("SELECT * FROM webhooks WHERE account_id = ? ORDER BY created_at, rowid")
          .all(accountId)) as unknown as WebhookRow[];
    return rows.map((row) => this.#toWebhook(row));
  }

  /** The webhooks of an account that are on, which receive its new messages. */
  enabledFor(accountId: string): readonly Webhook[] {
    return this.list(accountId).filter((webhook) => webhook.enabled);
  }

  /**
   * Turns a webhook on or off. Turning it off cancels its waiting deliveries, so that turning it
   * on later does not send old messages. Turning it on forgets earlier failures.
   */
  setEnabled(id: string, enabled: boolean, reason: DisabledReason = "paused"): Webhook | undefined {
    if (this.get(id) === undefined) {
      return undefined;
    }
    this.#transaction(() => {
      this.#run(
        "UPDATE webhooks SET disabled_reason = ?, failed_deliveries = CASE WHEN ? THEN 0 ELSE failed_deliveries END, updated_at = ? WHERE id = ?",
        enabled ? null : reason,
        enabled ? 1 : 0,
        this.#now(),
        id,
      );
      if (!enabled) {
        this.#cancelPending(id);
      }
    });
    return this.get(id);
  }

  /**
   * Stores an event for delivery, due at once. Returns its ID, or undefined when the webhook
   * already has too many waiting.
   */
  enqueue(webhookId: string, eventType: string, payload: string): string | undefined {
    if (this.pendingCount(webhookId) >= MAX_PENDING_PER_WEBHOOK) {
      return undefined;
    }
    const id = `msg_${randomBytes(12).toString("hex")}`;
    const now = this.#now();
    this.#run(
      `INSERT INTO deliveries (id, webhook_id, event_type, payload, state, next_attempt_at, created_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      id,
      webhookId,
      eventType,
      payload,
      now,
      now,
    );
    return id;
  }

  pendingCount(webhookId: string): number {
    const row = this.#database
      .prepare(
        "SELECT count(*) AS count FROM deliveries WHERE webhook_id = ? AND state = 'pending'",
      )
      .get(webhookId) as { count: number };
    return row.count;
  }

  /**
   * The next delivery of each webhook, if its time has come, leaving out the given webhooks.
   * Only the oldest waiting delivery of a webhook is ever handed out, so its endpoint receives
   * messages in the order they arrived, also when one of them has to be tried again.
   */
  due(limit: number, busyWebhooks: ReadonlySet<string> = new Set()): readonly DueDelivery[] {
    const rows = this.#database
      .prepare(
        `SELECT d.id, d.webhook_id, w.account_id, d.event_type, d.payload, d.attempts, d.created_at
         FROM deliveries d JOIN webhooks w ON w.id = d.webhook_id
         WHERE d.state = 'pending' AND d.next_attempt_at <= ? AND w.disabled_reason IS NULL
           AND d.rowid = (${HEAD_OF_QUEUE})
         ORDER BY d.next_attempt_at, d.created_at LIMIT ?`,
      )
      .all(this.#now(), limit + busyWebhooks.size) as unknown as Array<{
      id: string;
      webhook_id: string;
      account_id: string;
      event_type: string;
      payload: string;
      attempts: number;
      created_at: number;
    }>;
    return rows
      .filter((row) => !busyWebhooks.has(row.webhook_id))
      .slice(0, limit)
      .map((row) => ({
        id: row.id,
        webhookId: row.webhook_id,
        accountId: row.account_id,
        eventType: row.event_type,
        payload: row.payload,
        attempts: row.attempts,
        createdAt: row.created_at,
      }));
  }

  /** When the next delivery of any webhook is due, or undefined when none waits. */
  nextDueAt(): number | undefined {
    const row = this.#database
      .prepare(
        `SELECT min(d.next_attempt_at) AS next FROM deliveries d JOIN webhooks w ON w.id = d.webhook_id
         WHERE d.state = 'pending' AND w.disabled_reason IS NULL AND d.rowid = (${HEAD_OF_QUEUE})`,
      )
      .get() as { next: number | null };
    return row.next ?? undefined;
  }

  /** The endpoint accepted the delivery. Its content is dropped. */
  recordSuccess(deliveryId: string, status: number): void {
    this.#transaction(() => {
      const webhookId = this.#finish(deliveryId, "delivered", status, null);
      if (webhookId !== undefined) {
        this.#run("UPDATE webhooks SET failed_deliveries = 0 WHERE id = ?", webhookId);
      }
    });
  }

  /** A try failed, and the next one is due at the given time. */
  recordRetry(deliveryId: string, status: number | null, error: string, nextAt: number): void {
    this.#run(
      `UPDATE deliveries SET attempts = attempts + 1, last_status = ?, last_error = ?, next_attempt_at = ?
       WHERE id = ? AND state = 'pending'`,
      status,
      error,
      nextAt,
      deliveryId,
    );
  }

  /**
   * The last try failed. Its content is dropped. Returns true when the webhook was turned off
   * because too many deliveries failed in a row.
   */
  recordFailure(deliveryId: string, status: number | null, error: string): boolean {
    let disabled = false;
    this.#transaction(() => {
      const webhookId = this.#finish(deliveryId, "failed", status, error);
      if (webhookId === undefined) {
        return;
      }
      this.#run(
        "UPDATE webhooks SET failed_deliveries = failed_deliveries + 1 WHERE id = ?",
        webhookId,
      );
      const webhook = this.get(webhookId);
      if (webhook?.enabled && webhook.failedDeliveries >= FAILED_DELIVERIES_TO_DISABLE) {
        this.#run(
          "UPDATE webhooks SET disabled_reason = 'failing', updated_at = ? WHERE id = ?",
          this.#now(),
          webhookId,
        );
        this.#cancelPending(webhookId);
        disabled = true;
      }
    });
    return disabled;
  }

  /** The latest deliveries of a webhook, newest first, without their content. */
  deliveries(webhookId: string, limit: number): readonly Delivery[] {
    const rows = this.#database
      .prepare(
        `SELECT id, webhook_id, event_type, state, attempts, next_attempt_at, last_status, last_error,
           created_at, finished_at
         FROM deliveries WHERE webhook_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(webhookId, limit) as unknown as DeliveryRow[];
    return rows.map((row) => ({
      id: row.id,
      webhookId: row.webhook_id,
      eventType: row.event_type,
      state: row.state,
      attempts: row.attempts,
      nextAttemptAt:
        row.state === "pending" && row.next_attempt_at !== null ? iso(row.next_attempt_at) : null,
      lastStatus: row.last_status,
      lastError: row.last_error,
      createdAt: iso(row.created_at),
      finishedAt: row.finished_at === null ? null : iso(row.finished_at),
    }));
  }

  /** Drops finished deliveries that are old, or beyond the number kept for each webhook. */
  prune(): number {
    const before = this.#now() - KEEP_FINISHED_MS;
    const old = this.#run(
      "DELETE FROM deliveries WHERE state <> 'pending' AND finished_at < ?",
      before,
    ).changes;
    const extra = this.#run(
      `DELETE FROM deliveries WHERE id IN (
         SELECT id FROM (
           SELECT id, row_number() OVER (PARTITION BY webhook_id ORDER BY finished_at DESC, rowid DESC) AS rank
           FROM deliveries WHERE state <> 'pending'
         ) WHERE rank > ?
       )`,
      KEEP_FINISHED_PER_WEBHOOK,
    ).changes;
    return Number(old) + Number(extra);
  }

  #finish(
    deliveryId: string,
    state: "delivered" | "failed",
    status: number | null,
    error: string | null,
  ): string | undefined {
    const row = this.#database
      .prepare("SELECT webhook_id FROM deliveries WHERE id = ? AND state = 'pending'")
      .get(deliveryId) as { webhook_id: string } | undefined;
    if (row === undefined) {
      return undefined;
    }
    this.#run(
      `UPDATE deliveries SET state = ?, attempts = attempts + 1, last_status = ?, last_error = ?,
         payload = NULL, next_attempt_at = NULL, finished_at = ?
       WHERE id = ?`,
      state,
      status,
      error,
      this.#now(),
      deliveryId,
    );
    return row.webhook_id;
  }

  #cancelPending(webhookId: string): void {
    this.#run(
      `UPDATE deliveries SET state = 'canceled', payload = NULL, next_attempt_at = NULL, finished_at = ?
       WHERE webhook_id = ? AND state = 'pending'`,
      this.#now(),
      webhookId,
    );
  }

  #setChats(
    webhookId: string,
    chats: ReadonlyArray<{ readonly id: string; readonly name: string | null }>,
  ): void {
    this.#run("DELETE FROM webhook_chats WHERE webhook_id = ?", webhookId);
    const insert = this.#database.prepare(
      "INSERT OR IGNORE INTO webhook_chats (webhook_id, chat_id, name) VALUES (?, ?, ?)",
    );
    for (const chat of chats) {
      insert.run(webhookId, chat.id, chat.name);
    }
  }

  #require(id: string): Webhook {
    const webhook = this.get(id);
    if (webhook === undefined) {
      throw new Error("The webhook was just written and must exist.");
    }
    return webhook;
  }

  #toWebhook(row: WebhookRow): Webhook {
    const chats = this.#database
      .prepare("SELECT chat_id, name FROM webhook_chats WHERE webhook_id = ? ORDER BY rowid")
      .all(row.id) as unknown as Array<{ chat_id: string; name: string | null }>;
    return {
      id: row.id,
      accountId: row.account_id,
      name: row.name,
      url: row.url,
      allChats: row.all_chats === 1,
      chats: chats.map((chat) => ({ id: chat.chat_id, name: chat.name })),
      headerNames: parseHeaders(row.headers).map(([name]) => name),
      signed: row.secret !== null,
      enabled: row.disabled_reason === null,
      disabledReason: row.disabled_reason,
      failedDeliveries: row.failed_deliveries,
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
    };
  }

  #run(sql: string, ...values: SQLInputValue[]): { changes: number | bigint } {
    return this.#database.prepare(sql).run(...values);
  }

  #transaction(work: () => void): void {
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }
}
