import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BROWSER_PATH,
  BrowserNotFoundError,
  canUseSandbox,
  detectBrowser,
  findBrowserPath,
} from "./browser.js";

describe("browser", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "wa-mcp-browser-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  /** Writes a script that stands in for a browser. */
  async function fakeBrowser(name: string, body: string): Promise<string> {
    const path = join(directory, name);
    await writeFile(path, `#!/bin/sh\n${body}\n`);
    await chmod(path, 0o755);
    return path;
  }

  describe("findBrowserPath", () => {
    it("uses only the browser of the Docker image", () => {
      expect(BROWSER_PATH).toBe("/usr/local/bin/chromium-background");
    });

    it("returns the browser when it is an executable file", async () => {
      const browser = await fakeBrowser("chrome", "exit 0");

      expect(findBrowserPath(browser)).toBe(browser);
    });

    it("says to use Docker Compose when the server runs outside its image", async () => {
      const notExecutable = join(directory, "not-executable");
      await writeFile(notExecutable, "");
      const folder = join(directory, "folder");
      await mkdir(folder);

      for (const path of [join(directory, "missing"), notExecutable, folder]) {
        expect(() => findBrowserPath(path)).toThrow(BrowserNotFoundError);
      }
      expect(new BrowserNotFoundError().message).toContain("docker compose up");
    });
  });

  describe("canUseSandbox", () => {
    it("reports a browser that starts with its sandbox", async () => {
      expect(await canUseSandbox(await fakeBrowser("chrome", "exit 0"))).toBe(true);
    });

    it("reports a browser that the host stops, as in most containers", async () => {
      expect(await canUseSandbox(await fakeBrowser("chrome", "exit 1"))).toBe(false);
    });

    it("gives up on a browser that does not finish in time", async () => {
      const started = Date.now();

      expect(await canUseSandbox(await fakeBrowser("chrome", "sleep 10"), 100)).toBe(false);
      expect(Date.now() - started).toBeLessThan(5_000);
    });

    it("reports a browser that cannot be started", async () => {
      expect(await canUseSandbox(join(directory, "missing"))).toBe(false);
    });

    it("starts the browser headless, with the sandbox and a temporary profile it removes", async () => {
      const record = join(directory, "arguments");
      const browser = await fakeBrowser("chrome", `printf '%s\\n' "$@" > '${record}'`);

      await canUseSandbox(browser);

      const args = (await readFile(record, "utf8")).trim().split("\n");
      expect(args).toContain("--headless=new");
      expect(args).not.toContain("--no-sandbox");
      const profile = args.find((arg) => arg.startsWith("--user-data-dir="))?.slice(16) ?? "";
      expect(profile).not.toBe("");
      await expect(readFile(profile)).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  it("detectBrowser returns the path and whether the sandbox works", async () => {
    const browser = await fakeBrowser("chrome", "exit 1");

    expect(await detectBrowser(browser)).toEqual({ path: browser, sandbox: false });
  });
});
