import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  chromeArguments,
  createWebSessionFactory,
  profileDirectory,
  removeProfileLocks,
  toCloseReason,
  toReceivedMessage,
  WebSession,
} from "./web-session.js";

class FakeBrowser extends EventEmitter {
  readonly kill = vi.fn(() => true);
  readonly process = () => ({ kill: this.kill });
}

class FakePage extends EventEmitter {
  readonly evaluate = vi.fn();
}

class FakeClient extends EventEmitter {
  pupBrowser: FakeBrowser | undefined;
  pupPage: FakePage | undefined;
  readonly initialize = vi.fn(async () => {
    this.pupBrowser = new FakeBrowser();
    this.pupPage = new FakePage();
  });
  readonly destroy = vi.fn(async () => undefined);
  readonly logout = vi.fn(async () => undefined);
  readonly requestPairingCode = vi.fn(
    async (_phoneNumber: string, _showNotification?: boolean): Promise<string> => "ABCD1234",
  );
  // Reading is tested with the port itself.
  readonly getChats = vi.fn(async () => []);
  readonly getChatById = vi.fn();
  readonly searchMessages = vi.fn(async () => []);
  readonly getContactById = vi.fn();
  readonly getNumberId = vi.fn(async () => null);
  readonly getMessageById = vi.fn(async () => null);
  readonly sendMessage = vi.fn();
  readonly getProfilePicUrl = vi.fn();
  readonly getBroadcasts = vi.fn();
  readonly getLabels = vi.fn();
  readonly getChatsByLabelId = vi.fn();
  readonly getBlockedContacts = vi.fn();
  readonly getCommonGroups = vi.fn();
  readonly setProfilePicture = vi.fn();
  readonly deleteProfilePicture = vi.fn();
  readonly getInviteInfo = vi.fn();
  readonly acceptInvite = vi.fn();
  readonly createGroup = vi.fn();
  readonly setDisplayName = vi.fn();
  readonly setStatus = vi.fn();
  readonly saveOrEditAddressbookContact = vi.fn();
  readonly deleteAddressbookContact = vi.fn();
  readonly getChannels = vi.fn();
  readonly searchChannels = vi.fn();
  readonly getChannelByInviteCode = vi.fn();
  readonly subscribeToChannel = vi.fn();
  readonly unsubscribeFromChannel = vi.fn();
  readonly createChannel = vi.fn();
  readonly deleteChannel = vi.fn();
  readonly sendChannelAdminInvite = vi.fn();
  readonly revokeChannelAdminInvite = vi.fn();
  readonly demoteChannelAdmin = vi.fn();
  readonly acceptChannelAdminInvite = vi.fn();
  readonly transferChannelOwnership = vi.fn();
  readonly revokeStatusMessage = vi.fn();
  readonly sendResponseToScheduledEvent = vi.fn();
  readonly getContactLidAndPhone = vi.fn(
    async (_ids: string[]): Promise<Array<{ lid?: string; pn?: string }>> => [],
  );
}

function create(client = new FakeClient()) {
  const events = {
    onQrCode: vi.fn(),
    onPairingCode: vi.fn(),
    onSigningIn: vi.fn(),
    onReady: vi.fn(),
    onClosed: vi.fn(),
    onMessage: vi.fn(),
  };
  return { client, events, session: new WebSession(client, events, { openMs: 50, closeMs: 50 }) };
}

const never = () => new Promise<never>(() => undefined);

describe("pairing code", () => {
  it("asks WhatsApp for a code with a notification on the phone", async () => {
    const { client, session } = create();

    expect(await session.requestPairingCode("923001234567")).toBe("ABCD1234");
    expect(client.requestPairingCode).toHaveBeenCalledWith("923001234567", true);
  });

  it("gives up when WhatsApp sends no code in time", async () => {
    vi.useFakeTimers();
    try {
      const { client, session } = create();
      client.requestPairingCode.mockImplementation(never);

      const asked = session.requestPairingCode("923001234567");
      const checked = expect(asked).rejects.toThrow("did not send a pairing code");
      await vi.advanceTimersByTimeAsync(30_000);
      await checked;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("toCloseReason", () => {
  it.each([
    ["LOGOUT", "signed_out"],
    ["UNPAIRED", "signed_out"],
    ["UNPAIRED_IDLE", "signed_out"],
    ["Max qrcode retries reached", "sign_in_expired"],
    ["CONFLICT", "conflict"],
    ["PROXYBLOCK", "connection_lost"],
    [undefined, "connection_lost"],
  ])("turns %s into %s", (reason, expected) => {
    expect(toCloseReason(reason)).toBe(expected);
  });
});

describe("chromeArguments", () => {
  it("keeps the shared memory of Docker out of use, and the sandbox on by default", () => {
    expect(chromeArguments({ sandbox: true })).toEqual(["--disable-dev-shm-usage"]);
  });

  it("turns the sandbox off only when asked", () => {
    expect(chromeArguments({ sandbox: false })).toContain("--no-sandbox");
  });
});

function webMessage(from: string, overrides: Record<string, unknown> = {}) {
  return {
    id: { _serialized: `false_${from}_ABC` },
    from,
    to: "999@c.us",
    fromMe: false,
    timestamp: 1_764_583_200,
    type: "chat",
    body: "Hello",
    hasMedia: false,
    ...overrides,
  };
}

describe("received messages", () => {
  it("reports a new message from someone else", async () => {
    const { client, events } = create();
    client.getContactLidAndPhone.mockResolvedValue([{ lid: "555@lid", pn: "923001234567@c.us" }]);

    client.emit("message", webMessage("923001234567@c.us"));

    const received = events.onMessage.mock.calls[0]?.[0];
    expect(received.message).toMatchObject({ chatId: "923001234567@c.us", body: "Hello" });
    expect(await received.chatIds()).toEqual(["923001234567@c.us", "555@lid"]);
    expect(client.getContactLidAndPhone).toHaveBeenCalledWith(["923001234567@c.us"]);
  });

  it.each([
    ["the account's own message", webMessage("1@c.us", { fromMe: true })],
    ["a status", webMessage("status@broadcast")],
    ["a channel post", webMessage("1203@newsletter")],
  ])("leaves out %s", (_name, message) => {
    const { client, events } = create();

    client.emit("message", message);

    expect(events.onMessage).not.toHaveBeenCalled();
  });

  it("names a group by its own ID without asking WhatsApp", async () => {
    const lookup = vi.fn();
    const received = toReceivedMessage(
      webMessage("1203630@g.us", { author: "923001234567@c.us" }),
      lookup,
    );

    expect(await received?.chatIds()).toEqual(["1203630@g.us"]);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("keeps the chat's own ID when the lookup fails or finds nothing", async () => {
    const failing = toReceivedMessage(webMessage("555@lid"), async () => {
      throw new Error("Evaluation failed");
    });
    const empty = toReceivedMessage(webMessage("555@lid"), async () => [{}]);

    expect(await failing?.chatIds()).toEqual(["555@lid"]);
    expect(await empty?.chatIds()).toEqual(["555@lid"]);
  });

  it("stops waiting for a lookup that hangs", async () => {
    vi.useFakeTimers();
    try {
      const received = toReceivedMessage(webMessage("555@lid"), never);
      const ids = received?.chatIds();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await ids).toEqual(["555@lid"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("WebSession", () => {
  it("reports the events of the client", () => {
    const { client, events } = create();

    client.emit("qr", "code");
    client.emit("authenticated");
    client.emit("ready");
    client.emit("disconnected", "CONFLICT");
    client.emit("auth_failure", "private detail");

    expect(events.onQrCode).toHaveBeenCalledWith("code");
    client.emit("code", "WXYZ5678");
    expect(events.onPairingCode).toHaveBeenCalledWith("WXYZ5678");
    expect(events.onSigningIn).toHaveBeenCalledOnce();
    expect(events.onReady).toHaveBeenCalledOnce();
    expect(events.onClosed.mock.calls).toEqual([["conflict"], ["signed_out"]]);
  });

  it("reports a browser that crashes", async () => {
    const { client, events, session } = create();
    await session.start();

    client.pupBrowser?.emit("disconnected");

    expect(events.onClosed).toHaveBeenCalledExactlyOnceWith("connection_lost");
  });

  it("reports a tab of WhatsApp Web that crashes, because every later call would wait", async () => {
    const { client, events, session } = create();
    await session.start();

    client.pupPage?.emit("error", new Error("Page crashed!"));

    expect(events.onClosed).toHaveBeenCalledExactlyOnceWith("connection_lost");
  });

  it("does not report a browser that it closes itself", async () => {
    const { client, events, session } = create();
    await session.start();
    client.destroy.mockImplementation(async () => {
      client.pupBrowser?.emit("disconnected");
      return undefined;
    });

    await session.stop();

    expect(events.onClosed).not.toHaveBeenCalled();
  });

  it("signs out through WhatsApp, and then counts as stopped", async () => {
    const { client, session } = create();
    await session.start();

    await session.logout();
    await session.logout();
    await session.stop();

    expect(client.logout).toHaveBeenCalledOnce();
    expect(client.destroy).not.toHaveBeenCalled();
  });

  it("closes the browser when signing out does not finish", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { client, session } = create();
      await session.start();
      client.logout.mockImplementation(() => new Promise(() => undefined));

      const loggingOut = session.logout();
      await vi.advanceTimersByTimeAsync(20_000);
      await loggingOut;

      expect(client.destroy).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes on a failed start", async () => {
    const { client, session } = create();
    client.initialize.mockRejectedValue(new Error("no browser"));

    await expect(session.start()).rejects.toThrow("no browser");
    await session.stop();
  });

  it("closes once, also when asked twice or when closing fails", async () => {
    const { client, session } = create();
    await session.start();
    client.destroy.mockRejectedValue(new Error("already closed"));

    await session.stop();
    const calls = client.destroy.mock.calls.length;
    await session.stop();

    expect(client.destroy).toHaveBeenCalledTimes(calls);
  });

  it("closes a browser that appears after closing was requested", async () => {
    const { client, session } = create();
    let open = false;
    client.initialize.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      open = true;
    });
    client.destroy.mockImplementation(async () => {
      open = false;
      return undefined;
    });
    const starting = session.start();

    await session.stop();
    await starting;

    expect(open).toBe(false);
  });

  it("does not wait forever for a start that hangs", async () => {
    const { client, session } = create();
    client.initialize.mockImplementation(never);
    session.start().catch(() => undefined);

    await session.stop();

    expect(client.destroy).toHaveBeenCalled();
  });

  it("ends the browser process when closing hangs", async () => {
    const { client, session } = create();
    await session.start();
    client.destroy.mockImplementation(never);

    await session.stop();

    expect(client.pupBrowser?.kill).toHaveBeenCalledWith("SIGKILL");
  });
});

describe("createWebSessionFactory", () => {
  it("fails to start without a browser, and can still be stopped", async () => {
    const events = {
      onQrCode: vi.fn(),
      onPairingCode: vi.fn(),
      onSigningIn: vi.fn(),
      onReady: vi.fn(),
      onClosed: vi.fn(),
      onMessage: vi.fn(),
    };
    const session = createWebSessionFactory({
      path: "/nonexistent/chrome",
      dataDirectory: `${tmpdir()}/wa-mcp-test-${process.pid}`,
      sandbox: true,
    })("acc_test", events);

    await expect(session.start()).rejects.toThrow();
    await session.stop();
  });
});

describe("removeProfileLocks", () => {
  it("removes the marks of a browser that another container left, and keeps the profile", async () => {
    const dataDirectory = await mkdtemp(join(tmpdir(), "wa-mcp-profile-"));
    const profile = profileDirectory(dataDirectory, "acc_0123456789abcdef");
    try {
      await mkdir(profile);
      await symlink("old-container-host-123", join(profile, "SingletonLock"));
      await symlink("/tmp/missing/socket", join(profile, "SingletonSocket"));
      await writeFile(join(profile, "SingletonCookie"), "1");
      await writeFile(join(profile, "Local State"), "{}");

      removeProfileLocks(profile);

      expect(profile).toBe(join(dataDirectory, "session-acc_0123456789abcdef"));
      expect(await readdir(profile)).toEqual(["Local State"]);
    } finally {
      await rm(dataDirectory, { recursive: true, force: true });
    }
  });

  it("accepts a profile that does not exist yet", () => {
    expect(() => removeProfileLocks(join(tmpdir(), "wa-mcp-missing-profile"))).not.toThrow();
  });
});
