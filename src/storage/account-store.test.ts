import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileAccountStore, prepareDataDirectory } from "./account-store.js";

const PERSONAL = { id: "acc_0123456789abcdef", name: "Personal", connect: true };
const WORK = { id: "acc_fedcba9876543210", name: "Work", connect: false };

describe("FileAccountStore", () => {
  let directory: string;
  let store: FileAccountStore;

  beforeEach(async () => {
    directory = join(await mkdtemp(join(tmpdir(), "wa-mcp-store-")), "data");
    await prepareDataDirectory(directory);
    store = new FileAccountStore(directory);
  });

  afterEach(async () => {
    await rm(join(directory, ".."), { recursive: true, force: true });
  });

  it("creates the data folder readable only by the server's user", async () => {
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
  });

  it("protects a data folder that already exists", async () => {
    await chmod(directory, 0o755);

    await prepareDataDirectory(directory);

    expect((await stat(directory)).mode & 0o777).toBe(0o700);
  });

  it("returns no accounts before the first write", async () => {
    expect(await store.load()).toEqual({ kind: "loaded", accounts: [] });
  });

  it("returns what was saved, also to a new store on the same folder", async () => {
    await store.save([PERSONAL, WORK]);

    expect(await new FileAccountStore(directory).load()).toEqual({
      kind: "loaded",
      accounts: [PERSONAL, WORK],
    });
  });

  it("writes a file readable only by the server's user, and leaves no temporary file", async () => {
    await store.save([PERSONAL]);

    expect((await stat(join(directory, "accounts.json"))).mode & 0o777).toBe(0o600);
    expect(await readdir(directory)).toEqual(["accounts.json"]);
  });

  it("keeps only the stored fields", async () => {
    await store.save([{ ...PERSONAL, status: "connected" } as typeof PERSONAL]);

    expect(JSON.parse(await readFile(join(directory, "accounts.json"), "utf8"))).toEqual({
      version: 1,
      accounts: [PERSONAL],
    });
  });

  it("writes one after another, so the last list wins", async () => {
    await Promise.all([store.save([PERSONAL]), store.save([PERSONAL, WORK]), store.save([WORK])]);

    expect(await store.load()).toEqual({ kind: "loaded", accounts: [WORK] });
  });

  it.each([
    ["broken JSON", "{"],
    ["another version", JSON.stringify({ version: 2, accounts: [] })],
    ["an invalid ID", JSON.stringify({ version: 1, accounts: [{ ...PERSONAL, id: "../x" }] })],
    ["an unknown field", JSON.stringify({ version: 1, accounts: [{ ...PERSONAL, extra: 1 }] })],
  ])("moves aside a list with %s, and starts empty", async (_description, content) => {
    await writeFile(join(directory, "accounts.json"), content);

    const result = await store.load();

    expect(result).toMatchObject({ kind: "damaged" });
    const movedTo = result.kind === "damaged" ? result.movedTo : "";
    expect(movedTo).toMatch(/^accounts\.json\.damaged-\d+$/);
    expect(await readFile(join(directory, movedTo), "utf8")).toBe(content);
    expect(await store.load()).toEqual({ kind: "loaded", accounts: [] });
  });

  it("rejects a failed write, and a later write still works", async () => {
    const missing = new FileAccountStore(join(directory, "missing"));

    await expect(missing.save([PERSONAL])).rejects.toThrow();
    await prepareDataDirectory(join(directory, "missing"));
    await expect(missing.save([PERSONAL])).resolves.toBeUndefined();
  });

  it("reports a list that cannot be read", async () => {
    await prepareDataDirectory(join(directory, "accounts.json"));

    await expect(store.load()).rejects.toThrow();
  });
});
