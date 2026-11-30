import { accessSync, constants, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { AccountManager } from "./accounts/account-manager.js";
import type { SessionFactory } from "./accounts/session.js";
import { ConfigurationError, loadConfiguration } from "./config/configuration.js";
import type { Logger } from "./logging/logger.js";
import { createHttpServer } from "./server/http-server.js";
import { createMcpRequestHandler } from "./server/mcp-server.js";
import { FileAccountStore, prepareDataDirectory } from "./storage/account-store.js";
import { acquireVolumeLock, type LockTimings } from "./storage/volume-lock.js";
import { registerAccountTools } from "./tools/account-tools.js";
import { createWebSessionFactory } from "./whatsapp/web-session.js";

export const SHUTDOWN_GRACE_MS = 3_000;

export interface RunningServer {
  readonly port: number;
  /** Settles when another server took the data volume. The process must then stop. */
  readonly volumeLost: Promise<void>;
  /** Finishes the requests in progress, and closes what is left after the grace period. */
  stop(): Promise<void>;
}

export interface StartOptions {
  /** Replaces the configured port. Port 0 lets the system choose a free one. */
  readonly port?: number;
  /** Time that a request in progress has to finish when the server stops. */
  readonly shutdownGraceMs?: number;
  /** Replaces WhatsApp Web, so that tests need no browser. */
  readonly createSession?: SessionFactory;
  /** Replaces how often the lock of the data volume is renewed, and when it expires. */
  readonly lockTimings?: LockTimings;
}

/** Fails at startup, because otherwise the owner learns of it only when connecting an account. */
function assertExecutable(path: string): void {
  try {
    accessSync(path, constants.X_OK);
    if (statSync(path).isFile()) {
      return;
    }
  } catch {
    // Reported below.
  }
  throw new ConfigurationError(["CHROME_PATH must point to an executable file"]);
}

/**
 * Validates the configuration, takes the data volume and starts the server.
 *
 * @throws {ConfigurationError} when a variable is missing or invalid
 * @throws {VolumeInUseError} when another server uses the data volume
 */
export async function start(
  variables: NodeJS.ProcessEnv,
  logger: Logger,
  options: StartOptions = {},
): Promise<RunningServer> {
  const configuration = loadConfiguration(variables);
  if (options.createSession === undefined) {
    assertExecutable(configuration.chromePath);
  }
  await prepareDataDirectory(configuration.dataDirectory);
  let signalLost = (): void => undefined;
  const volumeLost = new Promise<void>((resolve) => {
    signalLost = resolve;
  });
  const lock = await acquireVolumeLock(
    configuration.dataDirectory,
    () => {
      logger.error("storage.lock_lost");
      signalLost();
    },
    options.lockTimings,
  );
  const accounts = new AccountManager(
    options.createSession ?? createWebSessionFactory(configuration),
    new FileAccountStore(configuration.dataDirectory),
    logger,
  );
  const handler = createMcpRequestHandler([registerAccountTools(accounts, logger)], logger);
  const server = createHttpServer({
    publicUrl: configuration.publicUrl,
    accessToken: configuration.accessToken,
    allowLocal: configuration.environment === "development",
    handler,
    logger,
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.port ?? configuration.port, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    await lock.release();
    throw error;
  }
  const { port } = server.address() as AddressInfo;
  logger.info("server.started", { port, environment: configuration.environment });
  // Accounts connect only once the server answers, so that a failed start leaves no browser.
  await accounts.restore();

  const stop = async (): Promise<void> => {
    const closed = new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    const forced = setTimeout(
      () => server.closeAllConnections(),
      options.shutdownGraceMs ?? SHUTDOWN_GRACE_MS,
    );
    await handler.close();
    server.closeIdleConnections();
    await closed;
    await accounts.stop();
    await lock.release();
    clearTimeout(forced);
    logger.info("server.stopped");
  };
  return { port, volumeLost, stop };
}
