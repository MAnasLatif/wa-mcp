import process from "node:process";
import { ConfigurationError } from "./config/configuration.js";
import { createLogger } from "./logging/logger.js";
import { start } from "./startup.js";

const logger = createLogger(process.stderr);

function explain(error: unknown): string {
  if (error instanceof ConfigurationError) {
    return error.message;
  }
  const code = error instanceof Error && "code" in error ? String(error.code) : "unknown";
  return code === "EADDRINUSE" ? "The port is already in use. Choose another PORT." : code;
}

try {
  const server = await start(process.env, logger);
  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (stopping) {
        process.exit(1);
      }
      stopping = true;
      server.stop().catch(() => {
        logger.error("server.stop_failed");
        process.exitCode = 1;
      });
    });
  }
} catch (error) {
  process.stderr.write(`The server could not start.\n${explain(error)}\n`);
  process.exitCode = 1;
}
