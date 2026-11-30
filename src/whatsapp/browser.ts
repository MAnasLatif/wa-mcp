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
 * Where Google Chrome and Chromium are usually installed, in the order they are tried. The
 * first one is the browser of the Docker image, which starts Chromium at the lowest priority.
 */
export const BROWSER_PATHS: readonly string[] = [
  "/usr/local/bin/chromium-background",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
];

/** A sandbox check that takes longer than this counts as failed. */
const SANDBOX_CHECK_TIMEOUT_MS = 20_000;

/** No browser was found. Its message is safe to show. */
export class BrowserNotFoundError extends Error {
  override readonly name = "BrowserNotFoundError";

  constructor() {
    super(
      "No Google Chrome or Chromium was found. Install one of them, or run the Docker image, which brings Chromium.",
    );
  }
}

/** Returns the first executable file among the paths. */
export function findBrowserPath(paths: readonly string[] = BROWSER_PATHS): string {
  for (const path of paths) {
    try {
      accessSync(path, constants.X_OK);
      if (statSync(path).isFile()) {
        return path;
      }
    } catch {
      // Not installed here. Try the next path.
    }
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
 * Finds the browser and checks its sandbox.
 *
 * @throws {BrowserNotFoundError} when no browser is installed
 */
export async function detectBrowser(paths: readonly string[] = BROWSER_PATHS): Promise<Browser> {
  const path = findBrowserPath(paths);
  return { path, sandbox: await canUseSandbox(path) };
}
