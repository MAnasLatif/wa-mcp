import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ClientGrant, STATIC_CLIENT_ID, scopesOf } from "./client-access.js";
import {
  ACCESS_TOKEN_LIFETIME_MS,
  CODE_LIFETIME_MS,
  hashToken,
  MAX_CLIENTS,
  OAuthStore,
  REFRESH_TOKEN_LIFETIME_MS,
} from "./oauth-store.js";

const REDIRECT = "https://client.example/callback";
const VERIFIER = "v".repeat(43);
const GRANT: ClientGrant = {
  accounts: ["acc_1", "acc_2"],
  level: "read",
  manage: false,
  defaultAccount: "acc_1",
};

describe("OAuthStore", () => {
  let directory: string;
  let now: number;
  let onSaveFailed: ReturnType<typeof vi.fn<() => void>>;
  let store: OAuthStore;

  const open = () => new OAuthStore(directory, onSaveFailed, () => now);

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "wa-mcp-oauth-"));
    now = 1_000_000;
    onSaveFailed = vi.fn<() => void>();
    store = open();
  });

  afterEach(async () => {
    await store.settle();
    await rm(directory, { recursive: true, force: true });
  });

  function registered(withSecret = false) {
    const result = store.register("Client", [REDIRECT], withSecret);
    if (result === undefined) {
      throw new Error("Not registered.");
    }
    return result;
  }

  function connect(grant = GRANT) {
    const { client } = registered();
    const code = store.createCode(client.id, REDIRECT, hashToken(VERIFIER), grant);
    const tokens = store.exchangeCode(code, client.id, REDIRECT, VERIFIER);
    if (tokens === undefined) {
      throw new Error("Not connected.");
    }
    return { id: client.id, code, ...tokens };
  }

  it("exchanges a code for tokens that give what the owner approved", () => {
    const { id, accessToken } = connect();

    expect(store.clientOfAccessToken(accessToken)).toBe(id);
    expect(store.accessOf(id)).toEqual({ clientId: id, ...GRANT });
    expect(store.approvedClients()).toMatchObject([{ id, name: "Client", approvedAt: now }]);
  });

  it.each([
    ["another verifier", { verifier: "w".repeat(43) }],
    ["another address", { redirect: "https://client.example/callback/" }],
    ["another client", { client: "client_x" }],
    ["too late", { late: CODE_LIFETIME_MS }],
  ])("refuses a code with %s, and it stays useless", (_name, wrong) => {
    const { client } = registered();
    const code = store.createCode(client.id, REDIRECT, hashToken(VERIFIER), GRANT);
    const at = now;
    now += "late" in wrong ? wrong.late : 0;

    expect(
      store.exchangeCode(
        code,
        "client" in wrong ? wrong.client : client.id,
        "redirect" in wrong ? wrong.redirect : REDIRECT,
        "verifier" in wrong ? wrong.verifier : VERIFIER,
      ),
    ).toBeUndefined();
    now = at;
    if (!("late" in wrong)) {
      expect(store.exchangeCode(code, client.id, REDIRECT, VERIFIER)).toBeUndefined();
    }
  });

  it("takes everything from a client whose code is used twice", () => {
    const { id, code, accessToken, refreshToken } = connect();

    expect(store.exchangeCode(code, id, REDIRECT, VERIFIER)).toBeUndefined();
    expect(store.clientOfAccessToken(accessToken)).toBeUndefined();
    expect(store.refresh(refreshToken, id)).toBeUndefined();
    expect(store.accessOf(id)).toBeUndefined();
  });

  it("ends access tokens after an hour and refresh tokens after thirty days", () => {
    const { id, accessToken, refreshToken } = connect();

    now += ACCESS_TOKEN_LIFETIME_MS - 1;
    expect(store.clientOfAccessToken(accessToken)).toBe(id);
    now += 1;
    expect(store.clientOfAccessToken(accessToken)).toBeUndefined();
    now += REFRESH_TOKEN_LIFETIME_MS;
    expect(store.refresh(refreshToken, id)).toBeUndefined();
  });

  it("replaces a refresh token on use, and takes everything when an old one returns", () => {
    const { id, refreshToken } = connect();
    const next = store.refresh(refreshToken, id);

    expect(next?.refreshToken).not.toBe(refreshToken);
    expect(store.clientOfAccessToken(next?.accessToken ?? "")).toBe(id);
    expect(store.refresh(refreshToken, id)).toBeUndefined();
    expect(store.clientOfAccessToken(next?.accessToken ?? "")).toBeUndefined();
    expect(store.refresh(next?.refreshToken ?? "", id)).toBeUndefined();
  });

  it("never lets a client use or end the tokens of another", () => {
    const first = connect();
    const second = connect();

    expect(store.refresh(first.refreshToken, second.id)).toBeUndefined();
    store.revokeToken(first.accessToken, second.id);
    store.revokeToken(first.refreshToken, second.id);
    expect(store.clientOfAccessToken(first.accessToken)).toBe(first.id);
    expect(store.accessOf(first.id)).toBeDefined();
  });

  it("ends an access token alone, and everything with the refresh token", () => {
    const { id, accessToken, refreshToken } = connect();

    store.revokeToken(accessToken, id);
    expect(store.clientOfAccessToken(accessToken)).toBeUndefined();
    expect(store.accessOf(id)).toBeDefined();
    store.revokeToken(refreshToken, id);
    expect(store.accessOf(id)).toBeUndefined();
    expect(store.revoke(id)).toBe(false);
  });

  it("revokes codes that were not exchanged yet", () => {
    const { id } = connect();
    const code = store.createCode(id, REDIRECT, hashToken(VERIFIER), GRANT);

    expect(store.revoke(id)).toBe(true);
    expect(store.exchangeCode(code, id, REDIRECT, VERIFIER)).toBeUndefined();
  });

  it("keeps clients, grants and defaults over a restart, and never a token or secret", async () => {
    const { id, accessToken, refreshToken } = connect();
    const { secret } = registered(true);
    store.setDefaultAccount(id, "acc_2");
    store.setDefaultAccount(STATIC_CLIENT_ID, "acc_1");
    await store.settle();

    const path = join(directory, "oauth.json");
    const text = await readFile(path, "utf8");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    for (const value of [accessToken, refreshToken, secret ?? "missing"]) {
      expect(text).not.toContain(value);
    }

    const next = open();
    expect(await next.load()).toEqual({ kind: "loaded", clients: 2, grants: 1 });
    expect(next.accessOf(id)?.defaultAccount).toBe("acc_2");
    expect(next.staticAccess()).toMatchObject({ manage: true, defaultAccount: "acc_1" });
    expect(next.clientOfAccessToken(accessToken)).toBeUndefined();
    expect(next.refresh(refreshToken, id)).toBeDefined();
    await next.settle();
  });

  it("starts empty without a file, and moves a damaged one aside", async () => {
    expect(await store.load()).toEqual({ kind: "loaded", clients: 0, grants: 0 });
    await writeFile(join(directory, "oauth.json"), "{");

    expect(await store.load()).toMatchObject({ kind: "damaged" });
    expect((await readdir(directory))[0]).toMatch(/^oauth\.json\.damaged-/);
  });

  it("reports a failed write and keeps working", async () => {
    await rm(directory, { recursive: true });
    const { id } = connect();
    await store.settle();

    expect(onSaveFailed).toHaveBeenCalled();
    expect(store.accessOf(id)).toBeDefined();
  });

  it("forgets a removed account, and a client without accounts never gets all of them", () => {
    const { id } = connect();
    store.setDefaultAccount(STATIC_CLIENT_ID, "acc_1");

    store.forgetAccount("acc_1");
    expect(store.accessOf(id)).toMatchObject({ accounts: ["acc_2"], defaultAccount: null });
    expect(store.staticAccess().defaultAccount).toBeNull();
    store.forgetAccount("acc_2");
    expect(store.accessOf(id)?.accounts).toEqual([]);
  });

  it("makes room only by dropping clients that nobody approved", () => {
    const { id } = connect();
    const unused = registered().client.id;
    while (store.client(unused) !== undefined) {
      registered();
      now += 1;
    }
    expect(store.client(id)).toBeDefined();

    const full = new OAuthStore(directory, onSaveFailed, () => now);
    for (let index = 0; index < MAX_CLIENTS; index += 1) {
      const { client } = full.register("Client", [REDIRECT], false) ?? {};
      const code = full.createCode(client?.id ?? "", REDIRECT, hashToken(VERIFIER), GRANT);
      full.exchangeCode(code, client?.id ?? "", REDIRECT, VERIFIER);
    }
    expect(full.register("Client", [REDIRECT], false)).toBeUndefined();
    return full.settle();
  });

  it("accepts a secret only when it is right, and none from a public client", () => {
    const { client, secret } = registered(true);

    expect(store.secretMatches(client, secret)).toBe(true);
    expect(store.secretMatches(client, `${secret}x`)).toBe(false);
    expect(store.secretMatches(client, undefined)).toBe(false);
    expect(store.secretMatches(registered().client, undefined)).toBe(true);
  });

  it("names the scopes of a grant", () => {
    expect(scopesOf(GRANT)).toEqual(["wa.read"]);
    expect(scopesOf({ ...GRANT, level: "write", manage: true })).toEqual([
      "wa.read",
      "wa.write",
      "wa.manage",
    ]);
  });
});
