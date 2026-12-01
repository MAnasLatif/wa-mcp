import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../logging/logger.js";
import type { AccountStore, LoadResult, StoredAccount } from "../storage/account-store.js";
import { FakePort } from "../testing/fake-whatsapp.js";
import { AccountError, AccountManager } from "./account-manager.js";
import type { CloseReason, SessionEvents, WhatsAppSession } from "./session.js";

class FakeSession implements WhatsAppSession {
  readonly port = new FakePort();
  isOpen = false;
  startError: Error | undefined;
  stopError: Error | undefined;
  stopDelayMs = 0;
  stops = 0;
  readonly accountId: string;
  readonly events: SessionEvents;

  constructor(accountId: string, events: SessionEvents) {
    this.accountId = accountId;
    this.events = events;
  }

  async start(): Promise<void> {
    if (this.startError) {
      throw this.startError;
    }
    this.isOpen = true;
  }

  async stop(): Promise<void> {
    this.stops += 1;
    await new Promise((resolve) => setTimeout(resolve, this.stopDelayMs));
    this.isOpen = false;
    if (this.stopError) {
      throw this.stopError;
    }
  }
}

class FakeStore implements AccountStore {
  accounts: readonly StoredAccount[] = [];
  result: LoadResult | undefined;
  saveError: Error | undefined;
  saves = 0;

  async load(): Promise<LoadResult> {
    return this.result ?? { kind: "loaded", accounts: this.accounts };
  }

  async save(accounts: readonly StoredAccount[]): Promise<void> {
    this.saves += 1;
    if (this.saveError) {
      throw this.saveError;
    }
    this.accounts = accounts;
  }
}

describe("AccountManager", () => {
  let store: FakeStore;
  let sessions: FakeSession[];
  let logs: string;
  let prepare: (session: FakeSession) => void;
  let manager: AccountManager;

  beforeEach(() => {
    store = new FakeStore();
    sessions = [];
    logs = "";
    prepare = () => undefined;
    manager = new AccountManager(
      (accountId, events) => {
        const session = new FakeSession(accountId, events);
        prepare(session);
        sessions.push(session);
        return session;
      },
      store,
      createLogger({
        write: (line: string) => {
          logs += line;
          return true;
        },
      }),
    );
  });

  function session(index = sessions.length - 1): FakeSession {
    const found = sessions[index];
    if (found === undefined) {
      throw new Error(`There is no session ${index}.`);
    }
    return found;
  }

  function statusOf(id: string) {
    return manager.list().find((account) => account.id === id);
  }

  async function connected(name = "Personal"): Promise<string> {
    const { id } = manager.add(name);
    await manager.connect(id);
    session().events.onReady();
    return id;
  }

  describe("adding", () => {
    it("gives every account its own identifier and leaves it disconnected", () => {
      const first = manager.add("Personal");
      const second = manager.add("Company");

      expect(first.id).toMatch(/^acc_[0-9a-f]{16}$/);
      expect(first.id).not.toBe(second.id);
      expect(manager.list()).toEqual([
        { id: first.id, name: "Personal", status: "disconnected" },
        { id: second.id, name: "Company", status: "disconnected" },
      ]);
      expect(sessions).toHaveLength(0);
    });

    it.each(["", "   ", "x".repeat(61)])("rejects the name %j", (name) => {
      expect(() => manager.add(name)).toThrow(AccountError);
    });

    it.each(["personal", " PERSONAL ", "Personal"])("rejects %j as a second Personal", (name) => {
      manager.add("Personal");

      expect(() => manager.add(name)).toThrow("already exists");
    });

    it("normalizes spaces in a name", () => {
      expect(manager.add("  My \n work  ").name).toBe("My work");
    });

    it("never logs a name", () => {
      manager.add("Very private name");

      expect(logs).not.toContain("private");
    });
  });

  describe("connecting", () => {
    it("reports every step", async () => {
      const { id } = manager.add("Personal");

      expect((await manager.connect(id)).status).toBe("starting");
      session().events.onQrCode("code-1");
      expect(statusOf(id)?.status).toBe("waiting_for_sign_in");
      session().events.onSigningIn();
      expect(statusOf(id)?.status).toBe("signing_in");
      session().events.onReady();
      expect(statusOf(id)?.status).toBe("connected");
    });

    it("logs each code by its number, and each status once", async () => {
      const { id } = manager.add("Personal");
      await manager.connect(id);
      session().events.onQrCode("code-1");
      session().events.onQrCode("code-2");
      session().events.onSigningIn();
      session().events.onSigningIn();

      const events = logs
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((line) => line["event"] !== "account.added")
        .map(({ event, status, number }) => ({ event, status, number }));
      expect(events).toEqual([
        { event: "account.status", status: "starting" },
        { event: "account.sign_in_code", number: 1 },
        { event: "account.status", status: "waiting_for_sign_in" },
        { event: "account.sign_in_code", number: 2 },
        { event: "account.status", status: "signing_in" },
      ]);

      await manager.disconnect(id);
      await manager.connect(id);
      session().events.onQrCode("code-3");
      expect(logs.trim().split("\n").at(-2)).toContain('"number":1');
    });

    it("opens one session, also when called many times at once", async () => {
      const { id } = manager.add("Personal");

      await Promise.all(Array.from({ length: 10 }, () => manager.connect(id)));

      expect(sessions).toHaveLength(1);
    });

    it("opens a separate session for each account", async () => {
      const first = await connected("Personal");
      const second = await connected("Company");

      expect(sessions.map((item) => item.accountId)).toEqual([first, second]);
    });

    it("rejects an account that does not exist", async () => {
      await expect(manager.connect("acc_missing")).rejects.toThrow(AccountError);
      await expect(manager.disconnect("acc_missing")).rejects.toThrow(AccountError);
      await expect(manager.waitForSignIn("acc_missing", 1)).rejects.toThrow(AccountError);
    });

    it("reports a failed start, closes what was opened, and can connect again", async () => {
      prepare = (item) => {
        item.startError = new Error("private detail");
      };
      const { id } = manager.add("Personal");
      await manager.connect(id);

      await vi.waitFor(() =>
        expect(statusOf(id)).toMatchObject({ status: "disconnected", problem: "start_failed" }),
      );
      expect(session().stops).toBe(1);
      expect(logs).not.toContain("private detail");

      prepare = () => undefined;
      expect(await manager.connect(id)).toEqual({ id, name: "Personal", status: "starting" });
      expect(sessions).toHaveLength(2);
    });
  });

  describe("closing", () => {
    it.each<CloseReason>(["signed_out", "sign_in_expired", "conflict", "connection_lost"])(
      "reports %s and stops the session",
      async (reason) => {
        const id = await connected();

        session().events.onClosed(reason);

        await vi.waitFor(() =>
          expect(statusOf(id)).toMatchObject({ status: "disconnected", problem: reason }),
        );
        expect(session().stops).toBe(1);
      },
    );

    it("does not affect another account", async () => {
      const first = await connected("Personal");
      const second = await connected("Company");

      session(0).events.onClosed("connection_lost");

      await vi.waitFor(() => expect(statusOf(first)?.status).toBe("disconnected"));
      expect(statusOf(second)).toEqual({ id: second, name: "Company", status: "connected" });
      expect(session(1).stops).toBe(0);
    });

    it("handles several reports of the same end once", async () => {
      const id = await connected();

      session().events.onClosed("signed_out");
      session().events.onClosed("connection_lost");

      await vi.waitFor(() => expect(statusOf(id)?.status).toBe("disconnected"));
      await manager.disconnect(id);
      expect(session().stops).toBe(1);
      expect(statusOf(id)?.problem).toBe("signed_out");
    });

    it("ignores late events of an earlier session", async () => {
      const id = await connected();
      const old = session();
      await manager.disconnect(id);
      await manager.connect(id);

      old.events.onReady();
      old.events.onQrCode("old-code");
      old.events.onSigningIn();
      old.events.onClosed("signed_out");
      await Promise.resolve();

      expect(statusOf(id)).toEqual({ id, name: "Personal", status: "starting" });
      expect(session().stops).toBe(0);
    });
  });

  describe("disconnecting", () => {
    it("is safe to repeat", async () => {
      const id = await connected();

      await Promise.all([manager.disconnect(id), manager.disconnect(id)]);

      expect(statusOf(id)).toEqual({ id, name: "Personal", status: "disconnected" });
      expect(session().stops).toBe(1);
    });

    it("completes although the session fails to stop", async () => {
      const id = await connected();
      session().stopError = new Error("private detail");

      expect((await manager.disconnect(id)).status).toBe("disconnected");
      expect(logs).toContain("account.stop_failed");
      expect(logs).not.toContain("private detail");
    });

    it("runs calls in order, so that a profile is never open twice and nothing stays open", async () => {
      let mostOpenAtOnce = 0;
      prepare = (item) => {
        item.stopDelayMs = 5;
        const open = sessions.filter((other) => other.isOpen).length + 1;
        mostOpenAtOnce = Math.max(mostOpenAtOnce, open);
      };
      const { id } = manager.add("Personal");
      const calls = Array.from({ length: 20 }, (_, index) =>
        index % 2 === 0 ? manager.connect(id) : manager.disconnect(id),
      );

      await Promise.all(calls);

      expect(statusOf(id)?.status).toBe("disconnected");
      expect(sessions).toHaveLength(10);
      expect(mostOpenAtOnce).toBe(1);
      expect(sessions.filter((item) => item.isOpen)).toEqual([]);
    });

    it("stops every account, also when one fails", async () => {
      await connected("Personal");
      await connected("Company");
      session(0).stopError = new Error("failed");

      await manager.stop();

      expect(manager.list().map((account) => account.status)).toEqual([
        "disconnected",
        "disconnected",
      ]);
    });
  });

  describe("waiting for the sign-in", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("returns a code that arrives while waiting", async () => {
      const { id } = manager.add("Personal");
      await manager.connect(id);
      const waiting = manager.waitForSignIn(id, 5_000);

      session().events.onQrCode("code-1");

      expect(await waiting).toEqual({ kind: "code", code: "code-1", ageMs: expect.any(Number) });
    });

    it("says how old the code is", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
      const { id } = manager.add("Personal");
      await manager.connect(id);
      session().events.onQrCode("code-1");
      vi.setSystemTime(new Date("2026-12-01T10:01:30Z"));

      expect(await manager.waitForSignIn(id, 10)).toEqual({
        kind: "code",
        code: "code-1",
        ageMs: 90_000,
      });
    });

    it("returns the newest code", async () => {
      const { id } = manager.add("Personal");
      await manager.connect(id);
      session().events.onQrCode("code-1");
      session().events.onQrCode("code-2");

      expect(await manager.waitForSignIn(id, 10)).toEqual({
        kind: "code",
        code: "code-2",
        ageMs: expect.any(Number),
      });
    });

    it("does not return a code once it has been used", async () => {
      const { id } = manager.add("Personal");
      await manager.connect(id);
      session().events.onQrCode("code-1");
      session().events.onSigningIn();

      expect(await manager.waitForSignIn(id, 10)).toEqual({ kind: "pending" });
      session().events.onReady();
      expect(await manager.waitForSignIn(id, 10)).toEqual({ kind: "connected" });
    });

    it("says that the account is disconnected, and why", async () => {
      const { id } = manager.add("Personal");
      expect(await manager.waitForSignIn(id, 10)).toEqual({ kind: "disconnected" });

      await manager.connect(id);
      const waiting = manager.waitForSignIn(id, 5_000);
      session().events.onClosed("sign_in_expired");

      expect(await waiting).toEqual({ kind: "disconnected", problem: "sign_in_expired" });
    });

    it("ends when the time is over or the caller cancels", async () => {
      const { id } = manager.add("Personal");
      await manager.connect(id);
      const controller = new AbortController();

      expect(await manager.waitForSignIn(id, 10)).toEqual({ kind: "pending" });
      const waiting = manager.waitForSignIn(id, 60_000, controller.signal);
      controller.abort();
      expect(await waiting).toEqual({ kind: "pending" });
      expect(await manager.waitForSignIn(id, 60_000, controller.signal)).toEqual({
        kind: "pending",
      });
    });

    it("never logs a code", async () => {
      const { id } = manager.add("Personal");
      await manager.connect(id);
      session().events.onQrCode("secret-code");

      expect(logs).not.toContain("secret-code");
    });
  });

  it("gives what the tools can do only for a connected account", async () => {
    const { id } = manager.add("Personal");
    expect(() => manager.port(id)).toThrow("not connected");
    expect(() => manager.port("acc_unknown")).toThrow(AccountError);

    await manager.connect(id);
    expect(() => manager.port(id)).toThrow("not connected");

    session().events.onReady();
    expect(manager.port(id)).toBe(session().port);

    await manager.disconnect(id);
    expect(() => manager.port(id)).toThrow("not connected");
  });

  describe("keeping accounts", () => {
    async function settled(): Promise<void> {
      await vi.waitFor(() => expect(store.saves).toBeGreaterThan(0));
      await new Promise((resolve) => setImmediate(resolve));
    }

    it("keeps an added account, and whether it should connect", async () => {
      const { id } = manager.add("Personal");
      await settled();
      expect(store.accounts).toEqual([{ id, name: "Personal", connect: false }]);

      await manager.connect(id);
      expect(store.accounts).toEqual([{ id, name: "Personal", connect: true }]);

      await manager.disconnect(id);
      expect(store.accounts).toEqual([{ id, name: "Personal", connect: false }]);
    });

    it("keeps an account connecting after the server stops, so the restart connects it", async () => {
      const id = await connected();

      await manager.stop();

      expect(store.accounts).toEqual([{ id, name: "Personal", connect: true }]);
    });

    it.each(["signed_out", "sign_in_expired"] as const)(
      "does not connect again after %s, because that needs the owner",
      async (reason) => {
        const id = await connected();

        session().events.onClosed(reason);

        await vi.waitFor(() =>
          expect(store.accounts).toEqual([{ id, name: "Personal", connect: false }]),
        );
      },
    );

    it.each(["conflict", "connection_lost"] as const)(
      "connects again after a restart that follows %s",
      async (reason) => {
        const id = await connected();

        session().events.onClosed(reason);

        await vi.waitFor(() => expect(statusOf(id)?.status).toBe("disconnected"));
        expect(store.accounts).toEqual([{ id, name: "Personal", connect: true }]);
      },
    );

    it("restores every account, and connects those that were connected", async () => {
      store.accounts = [
        { id: "acc_0000000000000001", name: "Personal", connect: true },
        { id: "acc_0000000000000002", name: "Work", connect: false },
      ];

      await manager.restore();

      await vi.waitFor(() => expect(sessions).toHaveLength(1));
      expect(session().accountId).toBe("acc_0000000000000001");
      expect(manager.list()).toEqual([
        { id: "acc_0000000000000001", name: "Personal", status: "starting" },
        { id: "acc_0000000000000002", name: "Work", status: "disconnected" },
      ]);
      expect(() => manager.add("work")).toThrow(AccountError);
      expect(logs).toContain("storage.accounts_restored");
    });

    it("starts empty and reports a damaged list", async () => {
      store.result = { kind: "damaged", movedTo: "accounts.json.damaged-1" };

      await manager.restore();

      expect(manager.list()).toEqual([]);
      expect(logs).toContain("storage.accounts_damaged");
      expect(logs).toContain("accounts.json.damaged-1");
    });

    it("reports a failed write, and keeps working", async () => {
      store.saveError = new Error("disk full at /private/path");

      const { id } = manager.add("Personal");
      await manager.connect(id);
      session().events.onReady();

      await vi.waitFor(() => expect(logs).toContain("storage.save_failed"));
      expect(statusOf(id)?.status).toBe("connected");
      expect(logs).not.toContain("/private/path");
    });
  });
});
