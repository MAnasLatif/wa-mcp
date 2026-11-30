import type { AddressInfo } from "node:net";
import { AccountManager } from "./accounts/account-manager.js";
import type { SessionFactory } from "./accounts/session.js";
import { loadConfiguration } from "./config/configuration.js";
import type { Logger } from "./logging/logger.js";
import { createHttpServer } from "./server/http-server.js";
import { createMcpRequestHandler } from "./server/mcp-server.js";
import { registerAccountTools } from "./tools/account-tools.js";
import { createWebSessionFactory } from "./whatsapp/web-session.js";

const SHUTDOWN_GRACE_MS = 10_000;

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
    clearTimeout(forced);
    logger.info("server.stopped");
  };
  return { port, stop };
}
