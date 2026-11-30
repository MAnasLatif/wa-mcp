import type { Writable } from "node:stream";

export type LogFields = Readonly<Record<string, string | number | boolean>>;

/**
 * Writes structured logs. Callers pass only identifiers, states and counts:
 * never message content, names, phone numbers, tokens or QR codes.
 */
export interface Logger {
  info(event: string, fields?: LogFields): void;
  /** Something works, but less well or less safely than it should. */
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

const ERROR_NAME = /^[A-Za-z][A-Za-z0-9_]{0,59}$/;

/**
 * Describes an error by its class only. Messages of the browser and of WhatsApp Web can contain
 * phone numbers or message content, so they are never logged.
 */
export function errorFields(error: unknown): LogFields {
  if (error instanceof Error) {
    return { errorName: ERROR_NAME.test(error.name) ? error.name : "Error" };
  }
  return { errorType: error === null ? "null" : typeof error };
}

export function createLogger(output: Pick<Writable, "write">): Logger {
  const write = (level: string, event: string, fields: LogFields = {}) => {
    output.write(
      `${JSON.stringify({ time: new Date().toISOString(), level, event, ...fields })}\n`,
    );
  };
  return {
    info: (event, fields) => write("info", event, fields),
    warn: (event, fields) => write("warn", event, fields),
    error: (event, fields) => write("error", event, fields),
  };
}
