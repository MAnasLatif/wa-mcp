import process from "node:process";
import { ConfigurationError } from "./config/configuration.js";
import { createLogger, errorFields } from "./logging/logger.js";
import { start } from "./startup.js";

const logger = createLogger(process.stderr);

function explain(error: unknown): string {
  if (error instanceof ConfigurationError) {
    return error.message;
  }
  const code = error instanceof Error && "code" in error ? String(error.code) : "unknown";
  return code === "EADDRINUSE" ? "The port is already in use. Choose another PORT." : code;
}

// whatsapp-web.js runs its event handlers detached. Without this, a failure in the browser
// of one account would end the process and disconnect every other account.
process.on("unhandledRejection", (reason) =>
  logger.error("process.unhandled_rejection", errorFields(reason)),
);

try {
  const server = await start(process.env, logger);
  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (stopping) {
        process.exit(1);
      }
      stopping = true;
      // Timers inside whatsapp-web.js outlive its browsers and would delay the exit.
      server.stop().then(
        () => process.exit(0),
        () => {
          logger.error("server.stop_failed");
          process.exit(1);
        },
      );
    });
  }
} catch (error) {
  process.stderr.write(`The server could not start.\n${explain(error)}\n`);
  process.exitCode = 1;
}
