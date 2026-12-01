import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The browser that sessions start, and whether Chromium's sandbox works on this host. */
export interface Browser {
  readonly path: string;
  readonly sandbox: boolean;
}

/**
 * The Chromium of the Docker image, which it starts at the lowest priority. The server runs
 * only in its image, so it never uses a browser of the device.
 */
export const BROWSER_PATH = "/usr/local/bin/chromium-background";

/** A sandbox check that takes longer than this counts as failed. */
const SANDBOX_CHECK_TIMEOUT_MS = 20_000;

/** The image's browser is missing, so the server runs outside its image. Safe to show. */
export class BrowserNotFoundError extends Error {
  override readonly name = "BrowserNotFoundError";

  constructor() {
    super(
      "The browser of the Docker image was not found. The server runs only in its Docker image: start it with Docker Compose, as the README describes.",
    );
  }
}

/** Returns the path when it is an executable file. */
export function findBrowserPath(path: string = BROWSER_PATH): string {
  try {
    accessSync(path, constants.X_OK);
    if (statSync(path).isFile()) {
      return path;
    }
  } catch {
    // Reported below.
  }
  throw new BrowserNotFoundError();
}

/**
 * Starts the browser once with its sandbox and reports whether it worked. Most container
 * runtimes block the user namespaces that the sandbox needs, and Chromium then exits at once.
 */
export async function canUseSandbox(
  path: string,
  timeoutMs = SANDBOX_CHECK_TIMEOUT_MS,
): Promise<boolean> {
  const profile = await mkdtemp(join(tmpdir(), "wa-mcp-sandbox-check-"));
  try {
    return await new Promise<boolean>((resolve) => {
      const child = spawn(
        path,
        [
          "--headless=new",
          "--no-first-run",
          "--disable-gpu",
          `--user-data-dir=${profile}`,
          "--dump-dom",
          "about:blank",
        ],
        { stdio: "ignore" },
      );
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve(false);
      }, timeoutMs);
      child.once("error", () => {
        clearTimeout(timer);
        resolve(false);
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}

/**
 * Finds the image's browser and checks its sandbox.
 *
 * @throws {BrowserNotFoundError} when the server runs outside its image
 */
export async function detectBrowser(path: string = BROWSER_PATH): Promise<Browser> {
  const found = findBrowserPath(path);
  return { path: found, sandbox: await canUseSandbox(found) };
}
