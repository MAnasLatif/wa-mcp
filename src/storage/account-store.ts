import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

/** What is kept of an account, so that it can be restored after a restart. */
export interface StoredAccount {
  readonly id: string;
  readonly name: string;
  /** Whether the account is connected again at startup. */
  readonly connect: boolean;
}

export type LoadResult =
  | { readonly kind: "loaded"; readonly accounts: readonly StoredAccount[] }
  /** The name of the file that the damaged list was moved to, in the same folder. */
  | { readonly kind: "damaged"; readonly movedTo: string };

export interface AccountStore {
  /** Reads the list. A damaged list is moved aside, so that the next write does not destroy it. */
  load(): Promise<LoadResult>;
  save(accounts: readonly StoredAccount[]): Promise<void>;
}

/** The volume of the Docker image that holds the accounts and their sessions. */
export const DATA_DIRECTORY = "/data";

const FILE_NAME = "accounts.json";

const fileSchema = z.strictObject({
  version: z.literal(1),
  accounts: z.array(
    z.strictObject({
      id: z.string().regex(/^acc_[0-9a-f]{16}$/),
      name: z.string().min(1).max(60),
      connect: z.boolean(),
    }),
  ),
});

/** Creates the folder that holds sessions, readable only by the server's user. */
export async function prepareDataDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    // An existing folder keeps its mode, so it is set again.
    await chmod(directory, 0o700);
  } catch (error) {
    // A folder of another user, such as a mount, keeps the mode that its owner chose.
    if (!(error instanceof Error && "code" in error && error.code === "EPERM")) {
      throw error;
    }
  }
}

/**
 * Keeps the list of accounts in one file on the data volume. Writes go to a temporary file
 * that is then renamed, so a crash never leaves half a list.
 */
export class FileAccountStore implements AccountStore {
  readonly #path: string;
  readonly #directory: string;
  /** Writes run one after another, so an older list never replaces a newer one. */
  #writing: Promise<void> = Promise.resolve();

  constructor(directory: string) {
    this.#directory = directory;
    this.#path = join(directory, FILE_NAME);
  }

  async load(): Promise<LoadResult> {
    let text: string;
    try {
      text = await readFile(this.#path, "utf8");
    } catch (error) {
      if (isMissing(error)) {
        return { kind: "loaded", accounts: [] };
      }
      throw error;
    }
    const parsed = fileSchema.safeParse(parseJson(text));
    if (parsed.success) {
      return { kind: "loaded", accounts: parsed.data.accounts };
    }
    const movedTo = `${FILE_NAME}.damaged-${Date.now()}`;
    await rename(this.#path, join(this.#directory, movedTo));
    return { kind: "damaged", movedTo };
  }

  save(accounts: readonly StoredAccount[]): Promise<void> {
    const snapshot = accounts.map(({ id, name, connect }) => ({ id, name, connect }));
    const write = this.#writing.then(() => this.#write(snapshot));
    this.#writing = write.catch(() => undefined);
    return write;
  }

  async #write(accounts: readonly StoredAccount[]): Promise<void> {
    const temporary = join(this.#directory, `.${FILE_NAME}.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, `${JSON.stringify({ version: 1, accounts }, null, 2)}\n`, {
        mode: 0o600,
        flush: true,
      });
      await rename(temporary, this.#path);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
