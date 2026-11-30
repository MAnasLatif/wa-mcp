import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../logging/logger.js";
import { KEEP_AWAKE_INTERVAL_MS, startKeepAwake } from "./keep-awake.js";

describe("startKeepAwake", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function logs() {
    const lines: string[] = [];
    return { lines, logger: createLogger({ write: (line: string) => lines.push(line) > 0 }) };
  }

  it("requests the public health check at every interval, and stops", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async (_url: URL, _init: { signal: AbortSignal }) => ({
      ok: true,
      status: 200,
    }));
    const stop = startKeepAwake(new URL("https://wa.example.com"), logs().logger, { fetch });

    await vi.advanceTimersByTimeAsync(KEEP_AWAKE_INTERVAL_MS * 3);
    stop();
    await vi.advanceTimersByTimeAsync(KEEP_AWAKE_INTERVAL_MS * 3);

    expect(fetch).toHaveBeenCalledTimes(3);
    expect(String(fetch.mock.calls[0]?.[0])).toBe("https://wa.example.com/healthz");
  });

  it("stays within the 15 minutes after which Render puts a service to sleep", () => {
    expect(KEEP_AWAKE_INTERVAL_MS).toBeLessThanOrEqual(5 * 60_000);
  });

  it("logs a failure without the address, and keeps going", async () => {
    vi.useFakeTimers();
    const { lines, logger } = logs();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 502 })
      .mockRejectedValueOnce(new Error("private detail"))
      .mockResolvedValue({ ok: true, status: 200 });
    const stop = startKeepAwake(new URL("https://private.example.com"), logger, {
      intervalMs: 10,
      fetch,
    });

    await vi.advanceTimersByTimeAsync(30);
    stop();

    expect(fetch).toHaveBeenCalledTimes(3);
    expect(lines.map((line) => JSON.parse(line))).toMatchObject([
      { event: "keep_awake.failed", status: 502 },
      { event: "keep_awake.failed" },
    ]);
    expect(lines.join("")).not.toMatch(/private/);
  });
});
