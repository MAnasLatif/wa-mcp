import type { Logger } from "../logging/logger.js";

/** Render puts a free service to sleep after 15 minutes without a request. */
export const KEEP_AWAKE_INTERVAL_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 30_000;

export type Fetch = (
  url: URL,
  init: { signal: AbortSignal },
) => Promise<{ ok: boolean; status: number }>;

/**
 * Requests the public health check at a fixed interval. The request leaves the host and comes
 * back through the proxy of the host, so the host counts it as traffic. Returns a function that
 * stops it.
 */
export interface KeepAwakeOptions {
  readonly intervalMs?: number;
  readonly fetch?: Fetch;
}

export function startKeepAwake(
  publicUrl: URL,
  logger: Logger,
  options: KeepAwakeOptions = {},
): () => void {
  const target = new URL("/healthz", publicUrl);
  const request = options.fetch ?? fetch;
  const timer = setInterval(() => {
    request(target, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }).then(
      (response) => {
        if (!response.ok) {
          logger.error("keep_awake.failed", { status: response.status });
        }
      },
      () => logger.error("keep_awake.failed"),
    );
  }, options.intervalMs ?? KEEP_AWAKE_INTERVAL_MS);
  // The timer alone must not keep the process running.
  timer.unref();
  return () => clearInterval(timer);
}
