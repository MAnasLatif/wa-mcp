import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireVolumeLock, VolumeInUseError, type VolumeLock } from "./volume-lock.js";

// Wide enough that a loaded machine still takes a free lock well within the expiry.
const TIMINGS = { renewMs: 50, expiryMs: 1_000 };

describe("acquireVolumeLock", () => {
  let directory: string;
  const held: VolumeLock[] = [];

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "wa-mcp-lock-"));
  });

  afterEach(async () => {
    await Promise.all(held.splice(0).map((lock) => lock.release()));
    await rm(directory, { recursive: true, force: true });
  });

  async function acquire(onLost = () => undefined): Promise<VolumeLock> {
    const lock = await acquireVolumeLock(directory, onLost, TIMINGS);
    held.push(lock);
    return lock;
  }

  async function content(): Promise<{ owner: string; renewedAt: number }> {
    return JSON.parse(await readFile(join(directory, "server.lock"), "utf8"));
  }

  it("takes a free volume at once, with a file readable only by the server's user", async () => {
    const started = Date.now();

    await acquire();

    expect(Date.now() - started).toBeLessThan(TIMINGS.expiryMs);
    expect((await stat(join(directory, "server.lock"))).mode & 0o777).toBe(0o600);
  });

  it("renews the lock while it holds it", async () => {
    await acquire();
    const first = (await content()).renewedAt;

    await vi.waitFor(async () => expect((await content()).renewedAt).toBeGreaterThan(first));
  });

  it("refuses a volume that another server keeps renewing", async () => {
    await acquire();

    await expect(acquireVolumeLock(directory, () => undefined, TIMINGS)).rejects.toThrow(
      VolumeInUseError,
    );
  });

  it("takes over the lock of a server that crashed", async () => {
    await writeFile(
      join(directory, "server.lock"),
      JSON.stringify({ owner: "crashed", renewedAt: Date.now() }),
    );

    await acquire();

    expect((await content()).owner).not.toBe("crashed");
  });

  it.each(["{", JSON.stringify({ owner: 1 })])("takes over a damaged lock %s", async (text) => {
    await writeFile(join(directory, "server.lock"), text);
    const started = Date.now();

    await acquire();

    expect(Date.now() - started).toBeLessThan(TIMINGS.expiryMs);
  });

  it("deletes the lock on release, so a restart takes the volume at once", async () => {
    const lock = await acquire();

    await lock.release();
    held.length = 0;

    expect(await readdir(directory)).toEqual([]);
    const started = Date.now();
    await acquire();
    expect(Date.now() - started).toBeLessThan(TIMINGS.expiryMs);
  });

  it("reports when another server took the lock, and then leaves it alone", async () => {
    const onLost = vi.fn();
    const lock = await acquire(onLost);

    // A renewal that was already reading may write over one change, as a running server would
    // write over a rival's. The other server keeps renewing, so this one finds it in the end.
    await vi.waitFor(
      async () => {
        await writeFile(
          join(directory, "server.lock"),
          JSON.stringify({ owner: "other", renewedAt: Date.now() }),
        );
        expect(onLost).toHaveBeenCalledOnce();
      },
      { timeout: 5_000, interval: 20 },
    );
    await lock.release();
    expect((await content()).owner).toBe("other");
  });

  it("reports the loss once, also when renewals were already queued", async () => {
    const onLost = vi.fn();
    const lock = await acquireVolumeLock(directory, onLost, { renewMs: 1, expiryMs: 1_000 });

    for (let tick = 0; tick < 20; tick += 1) {
      await writeFile(
        join(directory, "server.lock"),
        JSON.stringify({ owner: "other", renewedAt: Date.now() }),
      );
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    await vi.waitFor(() => expect(onLost).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(onLost).toHaveBeenCalledOnce();
    await lock.release();
  });

  it("explains the problem without a path", () => {
    expect(new VolumeInUseError().message).toContain("data volume");
  });
});
