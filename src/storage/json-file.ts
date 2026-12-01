import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Writes JSON to a temporary file and renames it, so a crash never leaves half a file. Only the
 * server's user can read it, because these files hold sign-ins and token hashes.
 */
export async function writeJsonFile(
  directory: string,
  fileName: string,
  data: unknown,
): Promise<void> {
  const temporary = join(directory, `.${fileName}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600, flush: true });
    await rename(temporary, join(directory, fileName));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Parses JSON, and gives undefined instead of an error for text that is not JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
