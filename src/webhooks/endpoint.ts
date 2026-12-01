import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

/** A longer address is refused, so that the database and the page stay small. */
export const MAX_URL_LENGTH = 2_048;

/** A delivery that takes longer is counted as failed and tried again later. */
export const DELIVERY_TIMEOUT_MS = 10_000;

/** Why a delivery or an address failed, as a short code that is safe to show and log. */
export type EndpointErrorCode =
  | "invalid_url"
  | "private_address"
  | "dns_failed"
  | "timeout"
  | "connection_failed";

export class EndpointError extends Error {
  override readonly name = "EndpointError";
  readonly code: EndpointErrorCode;

  constructor(code: EndpointErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Addresses that are not on the public internet: this computer, private networks, the metadata
 * service of cloud hosts, and ranges for documentation, multicast and the future. A webhook may
 * not reach them, so that nobody can use the server to reach what only it can reach.
 */
const PRIVATE = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  PRIVATE.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  PRIVATE.addSubnet(network, prefix, "ipv6");
}

/**
 * Whether an IP address is outside the public internet. BlockList checks an IPv4 address written
 * inside IPv6, such as ::ffff:127.0.0.1, against the IPv4 ranges by itself.
 */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) {
    return true;
  }
  return PRIVATE.check(address, family === 4 ? "ipv4" : "ipv6");
}

/**
 * Checks an endpoint that the owner typed. It must use https, except in development, where a
 * receiver on the same computer is allowed over http.
 *
 * @throws {EndpointError} with the code invalid_url
 */
export function parseEndpoint(value: string, allowLocal: boolean): URL {
  const text = value.trim();
  if (text.length > MAX_URL_LENGTH || !URL.canParse(text)) {
    throw new EndpointError(
      "invalid_url",
      "Enter a full address, such as https://example.com/hook.",
    );
  }
  const url = new URL(text);
  if (url.protocol !== "https:" && !(allowLocal && url.protocol === "http:")) {
    throw new EndpointError("invalid_url", "The address must start with https://.");
  }
  if (url.username !== "" || url.password !== "") {
    throw new EndpointError(
      "invalid_url",
      "The address may not contain a user name or password. The secret proves who sends.",
    );
  }
  url.hash = "";
  return url;
}

/** The host of a URL without the brackets of an IPv6 address. */
function hostOf(url: URL): string {
  return url.hostname.replace(/^\[(.*)\]$/, "$1");
}

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

/**
 * Finds the addresses to connect to, and refuses a host with any private address. The delivery
 * connects only to these addresses, so a name that changes its address meanwhile cannot lead
 * the server elsewhere.
 *
 * @throws {EndpointError} with the code private_address or dns_failed
 */
export async function resolveEndpoint(
  url: URL,
  allowLocal: boolean,
): Promise<readonly ResolvedAddress[]> {
  const host = hostOf(url);
  let addresses: Array<{ address: string; family: number }>;
  if (isIP(host) !== 0) {
    addresses = [{ address: host, family: isIP(host) }];
  } else {
    try {
      addresses = await dnsLookup(host, { all: true, verbatim: true });
    } catch {
      throw new EndpointError("dns_failed", "The name of the endpoint could not be resolved.");
    }
  }
  if (addresses.length === 0) {
    throw new EndpointError("dns_failed", "The name of the endpoint has no address.");
  }
  if (!allowLocal && addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new EndpointError(
      "private_address",
      "The endpoint must be on the public internet. Private and local addresses are refused.",
    );
  }
  return addresses.map(({ address, family }) => ({ address, family: family === 6 ? 6 : 4 }));
}

export interface PostOptions {
  readonly url: URL;
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly allowLocal: boolean;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/**
 * Sends a POST and returns the status of the answer, whose body is read and dropped. Redirects
 * are not followed, so the address that was checked is the only one reached.
 *
 * @throws {EndpointError} when no answer came
 */
export async function postJson(options: PostOptions): Promise<number> {
  const { url, body, headers, allowLocal } = options;
  const timeoutMs = options.timeoutMs ?? DELIVERY_TIMEOUT_MS;
  const targets = await resolveEndpoint(url, allowLocal);
  const [first] = targets as [ResolvedAddress, ...ResolvedAddress[]];
  // Node.js asks for every address when it tries IPv6 and IPv4 side by side.
  const lookup: LookupFunction = (_hostname, lookupOptions, callback) => {
    if (lookupOptions.all === true) {
      (callback as unknown as (error: null, addresses: readonly ResolvedAddress[]) => void)(
        null,
        targets,
      );
    } else {
      callback(null, first.address, first.family);
    }
  };
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise<number>((resolve, reject) => {
    let settled = false;
    const finish = (outcome: () => void): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
        outcome();
      }
    };
    const request = send(url, {
      method: "POST",
      lookup,
      headers: {
        ...headers,
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(body)),
      },
    });
    // Settled before destroying, which reports an error of its own.
    const timer = setTimeout(() => {
      finish(() => reject(new EndpointError("timeout", "The endpoint did not answer in time.")));
      request.destroy();
    }, timeoutMs);
    const abort = (): void => {
      finish(() => reject(new EndpointError("timeout", "The delivery was stopped.")));
      request.destroy();
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    request.once("response", (response) => {
      const status = response.statusCode ?? 0;
      response.resume();
      response.once("end", () => finish(() => resolve(status)));
      response.once("error", () => finish(() => resolve(status)));
    });
    request.once("error", () =>
      finish(() =>
        reject(new EndpointError("connection_failed", "The endpoint could not be reached.")),
      ),
    );
    request.end(body);
  });
}
