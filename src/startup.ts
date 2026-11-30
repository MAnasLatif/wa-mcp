import { accessSync, constants, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { AccountManager } from "./accounts/account-manager.js";
import type { SessionFactory } from "./accounts/session.js";
import { ConfigurationError, loadConfiguration } from "./config/configuration.js";
import type { Logger } from "./logging/logger.js";
import { createHttpServer } from "./server/http-server.js";
import { type KeepAwakeOptions, startKeepAwake } from "./server/keep-awake.js";
import { createMcpRequestHandler } from "./server/mcp-server.js";
import { registerAccountTools } from "./tools/account-tools.js";
import { createWebSessionFactory } from "./whatsapp/web-session.js";

export const SHUTDOWN_GRACE_MS = 3_000;

export interface RunningServer {
  readonly port: number;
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
  /** Replaces the interval and the requests of KEEP_AWAKE, so that tests stay on this computer. */
  readonly keepAwake?: KeepAwakeOptions;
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
 * Validates the configuration and starts the server.
 *
 * @throws {ConfigurationError} when a variable is missing or invalid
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
  const accounts = new AccountManager(
    options.createSession ?? createWebSessionFactory(configuration),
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

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? configuration.port, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  logger.info("server.started", { port, environment: configuration.environment });
  const stopKeepAwake = configuration.keepAwake
    ? startKeepAwake(configuration.publicUrl, logger, options.keepAwake)
    : () => undefined;

  const stop = async (): Promise<void> => {
    stopKeepAwake();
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
    clearTimeout(forced);
    logger.info("server.stopped");
  };
  return { port, stop };
}
