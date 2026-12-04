import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { AccountManager } from "./accounts/account-manager.js";
import type { SessionFactory } from "./accounts/session.js";
import { createApprovalHandler } from "./approvals/approval-route.js";
import { ApprovalStore, OwnerPassword } from "./approvals/approval-store.js";
import {
  type Configuration,
  loadConfiguration,
  OWNER_PASSWORD_RECOMMENDED,
} from "./config/configuration.js";
import type { Logger } from "./logging/logger.js";
import { MediaLinks } from "./media/media-links.js";
import { createMediaHandler } from "./media/media-route.js";
import { STATIC_CLIENT_ID } from "./oauth/client-access.js";
import { createOAuthHandler } from "./oauth/oauth-route.js";
import { OAuthStore } from "./oauth/oauth-store.js";
import { createDisableHandler, DisableLinks, OwnerAlerts } from "./owner-check/alerts.js";
import { OwnerCheck } from "./owner-check/owner-check.js";
import { SelfChatMessenger } from "./owner-check/self-chat.js";
import { ApprovedContacts } from "./sending/approved-contacts.js";
import { SendJournal } from "./sending/send-journal.js";
import { createHttpServer } from "./server/http-server.js";
import { createMcpRequestHandler } from "./server/mcp-server.js";
import { SignInLinks } from "./sign-in/sign-in-links.js";
import { createSignInHandler } from "./sign-in/sign-in-route.js";
import { DATA_DIRECTORY, FileAccountStore, prepareDataDirectory } from "./storage/account-store.js";
import { acquireVolumeLock, type LockTimings } from "./storage/volume-lock.js";
import { registerAccountTools } from "./tools/account-tools.js";
import { registerApprovalTools } from "./tools/approval-tools.js";
import { registerChannelTools } from "./tools/channel-tools.js";
import { registerClientTools } from "./tools/client-tools.js";
import { registerComposeTools } from "./tools/compose-tools.js";
import { registerDetailTools } from "./tools/detail-tools.js";
import { registerGroupTools } from "./tools/group-tools.js";
import { registerMediaTools } from "./tools/media-tools.js";
import { registerReadTools } from "./tools/read-tools.js";
import { registerSendTools } from "./tools/send-tools.js";
import { registerWebhookTools } from "./tools/webhook-tools.js";
import { WebhookDispatcher } from "./webhooks/dispatcher.js";
import { SetupLinks } from "./webhooks/setup-links.js";
import { createSetupHandler } from "./webhooks/setup-route.js";
import { DATABASE_FILE, WebhookStore } from "./webhooks/webhook-store.js";
import { type Browser, detectBrowser } from "./whatsapp/browser.js";
import { createWebSessionFactory, profileDirectory } from "./whatsapp/web-session.js";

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
  /** The address to listen on. By default the server listens on every address. */
  readonly host?: string;
  /** Time that a request in progress has to finish when the server stops. */
  readonly shutdownGraceMs?: number;
  /** Replaces WhatsApp Web, so that tests need no browser. */
  readonly createSession?: SessionFactory;
  /** Replaces the browser that the server finds, so that tests need none. */
  readonly browser?: Browser;
  /** Replaces the volume of the Docker image, so that tests can use a temporary folder. */
  readonly dataDirectory?: string;
  /** Replaces how often the lock of the data volume is renewed, and when it expires. */
  readonly lockTimings?: LockTimings;
}

/**
 * Finds the browser at startup, because otherwise the owner learns of a missing one only when
 * connecting an account. The sandbox stays on wherever the host allows it.
 */
async function prepareBrowser(logger: Logger, browser?: Browser): Promise<Browser> {
  const found = browser ?? (await detectBrowser());
  if (found.sandbox) {
    logger.info("browser.sandbox", { sandbox: "on" });
  } else {
    logger.warn("browser.sandbox", { sandbox: "off", reason: "the host blocks it" });
  }
  return found;
}

/** The server runs without the password, so the log is the only place that can say why. */
function reportOwnerPassword(configuration: Configuration, logger: Logger): void {
  const { ownerPassword, ownerPasswordProblem } = configuration;
  if (ownerPasswordProblem !== undefined) {
    logger.error("configuration.owner_password_not_used", {
      reason: ownerPasswordProblem,
      off: "approvals and OAuth",
    });
  } else if (
    ownerPassword !== undefined &&
    [...ownerPassword].length < OWNER_PASSWORD_RECOMMENDED
  ) {
    logger.warn("configuration.owner_password_short", {
      recommended: OWNER_PASSWORD_RECOMMENDED,
    });
  }
}

/**
 * Validates the configuration, takes the data volume and starts the server.
 *
 * @throws {ConfigurationError} when a variable is missing or invalid
 * @throws {VolumeInUseError} when another server uses the data volume
 * @throws {BrowserNotFoundError} when the server runs outside its Docker image
 */
export async function start(
  variables: NodeJS.ProcessEnv,
  logger: Logger,
  options: StartOptions = {},
): Promise<RunningServer> {
  const configuration = loadConfiguration(variables);
  reportOwnerPassword(configuration, logger);
  const dataDirectory = options.dataDirectory ?? DATA_DIRECTORY;
  const createSession =
    options.createSession ??
    createWebSessionFactory({
      ...(await prepareBrowser(logger, options.browser)),
      dataDirectory: dataDirectory,
    });
  await prepareDataDirectory(dataDirectory);
  let signalLost = (): void => undefined;
  const volumeLost = new Promise<void>((resolve) => {
    signalLost = resolve;
  });
  const lock = await acquireVolumeLock(
    dataDirectory,
    () => {
      logger.error("storage.lock_lost");
      signalLost();
    },
    options.lockTimings,
  );
  const oauth = new OAuthStore(dataDirectory, () => logger.error("oauth.save_failed"));
  const approvedContacts = new ApprovedContacts(dataDirectory, () =>
    logger.error("contacts.save_failed"),
  );
  const isDevelopment = configuration.environment === "development";
  const databasePath = join(dataDirectory, DATABASE_FILE);
  const hadDatabase = existsSync(databasePath);
  const opened = WebhookStore.open(dataDirectory);
  if (opened.kind === "damaged") {
    logger.error("webhook.database_damaged", { movedTo: opened.movedTo });
  }
  const webhookStore = opened.store;
  const mediaLinks = new MediaLinks();
  const dispatcher = new WebhookDispatcher({
    store: webhookStore,
    logger,
    allowLocal: isDevelopment,
  });
  const accounts = new AccountManager(createSession, new FileAccountStore(dataDirectory), logger, {
    deleteProfile: async (accountId) => {
      await rm(profileDirectory(dataDirectory, accountId), { recursive: true, force: true });
      oauth.forgetAccount(accountId);
      webhookStore.deleteForAccount(accountId);
      approvedContacts.forgetAccount(accountId);
    },
    onMessage: (accountId, received) => dispatcher.receive(accountId, received),
  });
  const signInLinks = new SignInLinks();
  const setupLinks = new SetupLinks();
  const journal = new SendJournal();
  // Approvals and webhook pages share one count of wrong passwords: both are reached by links
  // that a client holds, and neither may give it more tries than the other.
  const ownerPassword =
    configuration.ownerPassword === undefined
      ? undefined
      : new OwnerPassword(configuration.ownerPassword);
  const approvals = new ApprovalStore(ownerPassword);
  // Every owner page confirms with a PIN in the owner's own WhatsApp chat, which no client can
  // read, and falls back to the owner password without a reachable account (#131).
  const messenger = new SelfChatMessenger(accounts, logger);
  const ownerCheck = new OwnerCheck(messenger, logger);
  const disableLinks = new DisableLinks();
  const alerts = new OwnerAlerts({
    messenger,
    links: disableLinks,
    publicUrl: configuration.publicUrl,
    logger,
  });
  const handler = createMcpRequestHandler(
    [
      registerAccountTools(accounts, signInLinks, configuration.publicUrl, logger),
      registerClientTools(accounts, oauth, logger),
      registerReadTools(accounts, logger),
      registerMediaTools(accounts, mediaLinks, configuration.publicUrl, logger),
      registerDetailTools(accounts, logger),
      registerSendTools(accounts, journal, approvedContacts, logger),
      registerComposeTools(accounts, journal, approvedContacts, logger),
      registerApprovalTools(
        accounts,
        approvals,
        journal,
        approvedContacts,
        configuration.publicUrl,
        logger,
      ),
      registerGroupTools(accounts, approvals, configuration.publicUrl, logger),
      registerChannelTools(accounts, approvals, journal, configuration.publicUrl, logger),
      registerWebhookTools({
        store: webhookStore,
        dispatcher,
        links: setupLinks,
        accounts,
        publicUrl: configuration.publicUrl,
        hasOwnerPassword: ownerPassword !== undefined,
        logger,
      }),
    ],
    (clientId) => (clientId === STATIC_CLIENT_ID ? oauth.staticAccess() : oauth.accessOf(clientId)),
    logger,
  );
  const server = createHttpServer({
    publicUrl: configuration.publicUrl,
    accessToken: configuration.accessToken,
    allowLocal: isDevelopment,
    handler,
    logger,
    media: createMediaHandler(mediaLinks, accounts, logger),
    approvals: createApprovalHandler(approvals, ownerCheck, ownerPassword),
    signIn: createSignInHandler(signInLinks, accounts),
    webhooks: createSetupHandler({
      links: setupLinks,
      store: webhookStore,
      password: ownerPassword,
      accounts,
      check: ownerCheck,
      onChange: (change) => void alerts.webhookChanged(change),
      allowLocal: isDevelopment,
      logger,
    }),
    disable: createDisableHandler({
      links: disableLinks,
      pauseWebhook: (webhookId) => webhookStore.setEnabled(webhookId, false) !== undefined,
      revokeClient: (clientId) => {
        oauth.revoke(clientId);
      },
      logger,
    }),
    ...(configuration.ownerPassword === undefined
      ? {}
      : {
          clientOfAccessToken: (token: string) => oauth.clientOfAccessToken(token),
          oauth: createOAuthHandler({
            store: oauth,
            accounts,
            publicUrl: configuration.publicUrl,
            // Anyone can reach the consent page, so wrong passwords there are counted apart and
            // cannot lock the owner out of approvals.
            password: new OwnerPassword(configuration.ownerPassword),
            check: ownerCheck,
            onClientApproved: (approval) => void alerts.clientApproved(approval),
            logger,
          }),
        }),
  });

  try {
    // Before the first request, so that a client's tokens are known when it calls.
    const loaded = await oauth.load();
    if (loaded.kind === "damaged") {
      logger.error("oauth.file_damaged", { movedTo: loaded.movedTo });
    }
    const contactsLoaded = await approvedContacts.load();
    if (contactsLoaded.kind === "damaged") {
      logger.error("contacts.file_damaged", { movedTo: contactsLoaded.movedTo });
    }
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.port ?? configuration.port, options.host, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    webhookStore.close();
    // A failed start leaves the volume as it found it.
    if (!hadDatabase) {
      await Promise.all(
        ["", "-wal", "-shm"].map((suffix) => rm(databasePath + suffix, { force: true })),
      );
    }
    await lock.release();
    throw error;
  }
  const { port } = server.address() as AddressInfo;
  logger.info("server.started", { port, environment: configuration.environment });
  // Sends what waited from before the restart. New messages arrive once the accounts connect.
  dispatcher.start();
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
    await dispatcher.stop();
    webhookStore.close();
    await oauth.settle();
    await approvedContacts.settle();
    await lock.release();
    clearTimeout(forced);
    logger.info("server.stopped");
  };
  return { port, volumeLost, stop };
}
