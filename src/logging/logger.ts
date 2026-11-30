import type { Writable } from "node:stream";

export type LogFields = Readonly<Record<string, string | number | boolean>>;

/**
 * Writes structured logs. Callers pass only identifiers, states and counts:
 * never message content, names, phone numbers, tokens or QR codes.
 */
export interface Logger {
  info(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

export function createLogger(output: Pick<Writable, "write">): Logger {
  const write = (level: string, event: string, fields: LogFields = {}) => {
    output.write(
      `${JSON.stringify({ time: new Date().toISOString(), level, event, ...fields })}\n`,
    );
  };
  return {
    info: (event, fields) => write("info", event, fields),
    error: (event, fields) => write("error", event, fields),
  };
}
