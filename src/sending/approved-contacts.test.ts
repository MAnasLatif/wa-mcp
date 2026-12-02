import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakePort } from "../testing/fake-whatsapp.js";
import { ApprovedContacts, MAX_APPROVED_PER_ACCOUNT } from "./approved-contacts.js";
import { existingChat } from "./send-rules.js";

const ACCOUNT = "acc_0123456789abcdef";

describe("ApprovedContacts", () => {
  let directory: string;
  let now: number;
  let failures: number;
  let opened: ApprovedContacts[];

  const open = () => {
    const contacts = new ApprovedContacts(
      directory,
      () => {
        failures += 1;
      },
      () => now,
    );
    opened.push(contacts);
    return contacts;
  };

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "wa-mcp-contacts-"));
    now = Date.UTC(2026, 11, 2, 10);
    failures = 0;
    opened = [];
  });

  afterEach(async () => {
    // A save may still write its temporary file, which would keep the folder from going (#112).
    await Promise.all(opened.map((contacts) => contacts.settle()));
    await rm(directory, { recursive: true, force: true });
  });

  it("approves contacts for one account, newest first, and keeps the first approval", async () => {
    const contacts = open();
    expect(await contacts.load()).toEqual({ kind: "loaded", contacts: 0 });

    contacts.add(ACCOUNT, [{ chatId: "1@c.us", label: "+1" }]);
    now += 1_000;
    contacts.add(ACCOUNT, [
      { chatId: "2@c.us", label: "+2" },
      { chatId: "1@c.us", label: "+1 again" },
    ]);

    expect(contacts.labelOf(ACCOUNT, "1@c.us")).toBe("+1");
    expect(contacts.labelOf("acc_ffffffffffffffff", "1@c.us")).toBeUndefined();
    expect(contacts.list(ACCOUNT).map(({ chatId }) => chatId)).toEqual(["2@c.us", "1@c.us"]);
    expect(contacts.list("acc_ffffffffffffffff")).toEqual([]);
  });

  it("keeps approvals after a restart in a private file, and forgets a removed account", async () => {
    const contacts = open();
    contacts.add(ACCOUNT, [{ chatId: "1@c.us", label: "+1" }]);
    contacts.add("acc_ffffffffffffffff", [{ chatId: "2@c.us", label: "+2" }]);
    await contacts.settle();
    expect((await stat(join(directory, "approved-contacts.json"))).mode & 0o777).toBe(0o600);

    const again = open();
    expect(await again.load()).toEqual({ kind: "loaded", contacts: 2 });
    expect(again.labelOf(ACCOUNT, "1@c.us")).toBe("+1");

    again.forgetAccount(ACCOUNT);
    again.forgetAccount(ACCOUNT);
    await again.settle();
    const third = open();
    await third.load();
    expect(third.list(ACCOUNT)).toEqual([]);
    expect(third.labelOf("acc_ffffffffffffffff", "2@c.us")).toBe("+2");
  });

  it("takes an approval back", async () => {
    const contacts = open();
    contacts.add(ACCOUNT, [{ chatId: "1@c.us", label: "+1" }]);

    expect(contacts.remove(ACCOUNT, "1@c.us")).toBe(true);
    expect(contacts.remove(ACCOUNT, "1@c.us")).toBe(false);
    expect(contacts.labelOf(ACCOUNT, "1@c.us")).toBeUndefined();
  });

  it("refuses more approvals than an account may have", () => {
    const contacts = open();
    contacts.add(
      ACCOUNT,
      Array.from({ length: MAX_APPROVED_PER_ACCOUNT }, (_, index) => ({
        chatId: `${index}@c.us`,
        label: `+${index}`,
      })),
    );

    expect(() => contacts.add(ACCOUNT, [{ chatId: "new@c.us", label: "+0" }])).toThrow(
      `at most ${MAX_APPROVED_PER_ACCOUNT}`,
    );
    // Approving one that is already approved needs no room.
    expect(() => contacts.add(ACCOUNT, [{ chatId: "0@c.us", label: "+0" }])).not.toThrow();
  });

  it("moves a damaged file aside and starts empty", async () => {
    await writeFile(join(directory, "approved-contacts.json"), "{ not json");

    const contacts = open();
    const loaded = await contacts.load();

    expect(loaded.kind).toBe("damaged");
    expect(await readdir(directory)).toContain(
      loaded.kind === "damaged" ? loaded.movedTo : "missing",
    );
    expect(contacts.list(ACCOUNT)).toEqual([]);
  });

  it("reports a failed write and keeps working", async () => {
    const contacts = new ApprovedContacts(join(directory, "missing"), () => {
      failures += 1;
    });
    opened.push(contacts);
    contacts.add(ACCOUNT, [{ chatId: "1@c.us", label: "+1" }]);
    await contacts.settle();

    expect(failures).toBe(1);
    expect(contacts.labelOf(ACCOUNT, "1@c.us")).toBe("+1");
  });

  it("writes several changes made at once in one go", async () => {
    const contacts = open();
    contacts.add(ACCOUNT, [{ chatId: "1@c.us", label: "+1" }]);
    contacts.add(ACCOUNT, [{ chatId: "2@c.us", label: "+2" }]);
    await contacts.settle();

    const saved = JSON.parse(await readFile(join(directory, "approved-contacts.json"), "utf8"));
    expect(saved.contacts).toHaveLength(2);
  });
});

describe("existingChat", () => {
  it("accepts a chat of the list, the account itself, and an approved contact", async () => {
    const port = new FakePort();
    port.chats = [
      {
        id: "1@c.us",
        name: "Ali",
        isGroup: false,
        unreadCount: 0,
        lastActivity: null,
        archived: false,
        pinned: false,
        muted: false,
        isReadOnly: false,
      },
    ];

    expect(await existingChat(port, "1@c.us")).toBe("Ali");
    expect(await existingChat(port, "999@c.us")).toBe("You");
    expect(await existingChat(port, "2@c.us", "+2")).toBe("+2");
    await expect(existingChat(port, "2@c.us")).rejects.toThrow("wa_approve_contacts");
  });
});
