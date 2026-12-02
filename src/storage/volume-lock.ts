import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { isMissing } from "./account-store.js";

const FILE_NAME = "server.lock";

export interface LockTimings {
  /** How often the holder renews the lock. */
  readonly renewMs: number;
  /** How long a lock stays valid without renewal. A crashed server's lock expires after it. */
  readonly expiryMs: number;
}

export const DEFAULT_LOCK_TIMINGS: LockTimings = { renewMs: 5_000, expiryMs: 20_000 };

/** Another server uses the same data volume. Its message is safe to show. */
export class VolumeInUseError extends Error {
  override readonly name = "VolumeInUseError";

  constructor() {
    super(
      "Another server uses this data volume. Stop it, or give this server its own volume, because two servers would damage the sessions.",
    );
  }
}

const lockSchema = z.object({ owner: z.string(), renewedAt: z.number() });
type LockContent = z.infer<typeof lockSchema>;

export interface VolumeLock {
  /** Stops renewing and deletes the lock, if this server still holds it. */
  release(): Promise<void>;
}

/**
 * Takes the lock of a data volume, so that only one server uses its sessions. The lock is
 * a file that the holder renews. Chromium's own profile lock names the host, and Docker gives
 * a recreated container a new host name, so it cannot tell a crashed server from a running one.
 *
 * @param onLost called when another server took the lock, which only happens after this
 *   server could not renew it in time
 * @throws {VolumeInUseError} when another server renews the lock while this one waits
 */
export async function acquireVolumeLock(
  directory: string,
  onLost: () => void,
  timings: LockTimings = DEFAULT_LOCK_TIMINGS,
): Promise<VolumeLock> {
  const path = join(directory, FILE_NAME);
  const owner = randomUUID();

  const found = await readLock(path);
  if (found !== undefined) {
    // Wait until the lock would have expired, and see whether its holder renewed it.
    const waitMs = found.renewedAt + timings.expiryMs - Date.now();
    if (waitMs > 0) {
      await sleep(waitMs);
      const again = await readLock(path);
      if (again !== undefined && again.renewedAt !== found.renewedAt) {
        throw new VolumeInUseError();
      }
    }
  }
  await writeLock(directory, path, { owner, renewedAt: Date.now() });

  let lost = false;
  let released = false;
  let renewing: Promise<void> = Promise.resolve();
  const renew = async (): Promise<void> => {
    // A renewal queued before the loss must not report it a second time.
    if (released || lost) {
      return;
    }
    const current = await readLock(path);
    if (released || lost) {
      return;
    }
    if (current?.owner !== owner) {
      lost = true;
      clearInterval(timer);
      onLost();
      return;
    }
    await writeLock(directory, path, { owner, renewedAt: Date.now() });
  };
  const timer = setInterval(() => {
    // A failed renewal is tried again on the next tick. The lock expires only after several.
    renewing = renewing.then(renew).catch(() => undefined);
  }, timings.renewMs);
  timer.unref();

  return {
    async release() {
      released = true;
      clearInterval(timer);
      // A renewal in progress would otherwise write the lock again after it is deleted.
      await renewing;
      if (!lost && (await readLock(path))?.owner === owner) {
        await rm(path, { force: true });
      }
    },
  };
}

async function readLock(path: string): Promise<LockContent | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) {
      return undefined;
    }
    throw error;
  }
  try {
    const parsed = lockSchema.safeParse(JSON.parse(text));
    // A damaged lock counts as expired long ago.
    return parsed.success ? parsed.data : { owner: "", renewedAt: 0 };
  } catch {
    return { owner: "", renewedAt: 0 };
  }
}

async function writeLock(directory: string, path: string, content: LockContent): Promise<void> {
  const temporary = join(directory, `.${FILE_NAME}.${content.owner}.tmp`);
  await writeFile(temporary, JSON.stringify(content), { mode: 0o600 });
  await rename(temporary, path);
}
