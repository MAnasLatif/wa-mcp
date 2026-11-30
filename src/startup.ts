import { ConfigurationError, loadConfiguration } from "./config/configuration.js";

interface Output {
  write(text: string): unknown;
}

/** Validates the configuration and returns the process exit code. */
export function start(variables: NodeJS.ProcessEnv, stdout: Output, stderr: Output): number {
  try {
    loadConfiguration(variables);
  } catch (error) {
    if (!(error instanceof ConfigurationError)) {
      throw error;
    }
    stderr.write(`${error.message}\n`);
    return 1;
  }
  stdout.write("Configuration is valid.\n");
  return 0;
}
