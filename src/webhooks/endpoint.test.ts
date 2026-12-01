import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  EndpointError,
  isPrivateAddress,
  parseEndpoint,
  postJson,
  resolveEndpoint,
} from "./endpoint.js";
import { deliveryHeaders, sign } from "./signature.js";

describe("isPrivateAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.20.0.5",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "::ffff:127.0.0.1",
    "fd00::1",
    "fe80::1",
    "ff02::1",
    "2001:db8::1",
    "not an address",
  ])("refuses %s", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "172.32.0.1"])("accepts %s", (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });
});

describe("parseEndpoint", () => {
  it("accepts https and drops a fragment", () => {
    expect(parseEndpoint("  https://example.com/hook?key=1#part ", false).href).toBe(
      "https://example.com/hook?key=1",
    );
  });

  it.each([
    ["not a url", "full address"],
    ["http://example.com/hook", "https://"],
    ["ftp://example.com", "https://"],
    ["https://user:pass@example.com", "user name or password"],
    [`https://example.com/${"a".repeat(2_100)}`, "full address"],
  ])("refuses %s", (value, message) => {
    expect(() => parseEndpoint(value, false)).toThrow(message);
  });

  it("accepts http only in development", () => {
    expect(parseEndpoint("http://localhost:4000/hook", true).protocol).toBe("http:");
  });
});

describe("resolveEndpoint", () => {
  it("refuses a private address, written out or behind a name", async () => {
    for (const url of ["https://127.0.0.1/hook", "https://[::1]/hook", "https://localhost/hook"]) {
      await expect(resolveEndpoint(new URL(url), false)).rejects.toMatchObject({
        code: "private_address",
      });
    }
  });

  it("allows a local address in development", async () => {
    expect(await resolveEndpoint(new URL("http://[::1]:4000/"), true)).toEqual([
      { address: "::1", family: 6 },
    ]);
  });

  it("reports a name that does not resolve", async () => {
    await expect(
      resolveEndpoint(new URL("https://no-such-host.invalid/"), false),
    ).rejects.toMatchObject({ code: "dns_failed" });
  });

  it("accepts a public address", async () => {
    expect(await resolveEndpoint(new URL("https://8.8.8.8/"), false)).toEqual([
      { address: "8.8.8.8", family: 4 },
    ]);
  });
});

describe("postJson", () => {
  let server: Server | undefined;

  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
    server = undefined;
  });

  async function receiver(
    handle: (request: IncomingMessage, body: string, response: ServerResponse) => void,
  ): Promise<URL> {
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => handle(request, body, response));
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return new URL(`http://localhost:${port}/hook?key=1`);
  }

  it("posts the body with the headers to the checked address and returns the status", async () => {
    const seen: Array<{ headers: IncomingMessage["headers"]; body: string; url?: string }> = [];
    const url = await receiver((request, body, response) => {
      seen.push({ headers: request.headers, body, ...(request.url ? { url: request.url } : {}) });
      response.writeHead(202).end("ignored");
    });

    const status = await postJson({
      url,
      body: '{"a":1}',
      headers: { "webhook-id": "msg_1" },
      allowLocal: true,
    });

    expect(status).toBe(202);
    expect(seen).toEqual([
      expect.objectContaining({
        body: '{"a":1}',
        url: "/hook?key=1",
        headers: expect.objectContaining({
          "content-type": "application/json",
          "content-length": "7",
          "webhook-id": "msg_1",
        }),
      }),
    ]);
  });

  it("does not follow a redirect", async () => {
    const url = await receiver((_request, _body, response) => {
      response.writeHead(302, { location: "http://169.254.169.254/" }).end();
    });

    expect(await postJson({ url, body: "{}", headers: {}, allowLocal: true })).toBe(302);
  });

  it("refuses a local address outside development without connecting", async () => {
    let reached = false;
    const url = await receiver((_request, _body, response) => {
      reached = true;
      response.end();
    });

    await expect(postJson({ url, body: "{}", headers: {}, allowLocal: false })).rejects.toThrow(
      EndpointError,
    );
    expect(reached).toBe(false);
  });

  it("gives up on an endpoint that does not answer in time", async () => {
    const url = await receiver(() => undefined);

    await expect(
      postJson({ url, body: "{}", headers: {}, allowLocal: true, timeoutMs: 50 }),
    ).rejects.toMatchObject({ code: "timeout" });
  });

  it("stops when asked", async () => {
    const url = await receiver(() => undefined);
    const controller = new AbortController();

    const posting = postJson({
      url,
      body: "{}",
      headers: {},
      allowLocal: true,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 20);

    await expect(posting).rejects.toMatchObject({ code: "timeout" });
  });

  it("reports an endpoint that cannot be reached", async () => {
    const url = await receiver(() => undefined);
    server?.close();
    server = undefined;

    await expect(
      postJson({ url, body: "{}", headers: {}, allowLocal: true }),
    ).rejects.toMatchObject({ code: "connection_failed" });
  });
});

describe("signature", () => {
  it("matches the test vector of Standard Webhooks", () => {
    expect(
      sign(
        "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
        "msg_p5jXN8AQM9LWM0D4loKWxJek",
        1614265330,
        '{"test": 2432232314}',
      ),
    ).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("builds the headers of a delivery, signed only with a secret", () => {
    expect(deliveryHeaders("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "msg_1", 10, "{}")).toEqual({
      "webhook-id": "msg_1",
      "webhook-timestamp": "10",
      "webhook-signature": sign("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "msg_1", 10, "{}"),
    });
    expect(deliveryHeaders(null, "msg_1", 10, "{}")).toEqual({
      "webhook-id": "msg_1",
      "webhook-timestamp": "10",
    });
  });

  it("uses a secret in another format as its own bytes", () => {
    const expected = createHmac("sha256", "my own signing secret")
      .update("msg_1.10.{}")
      .digest("base64");

    expect(sign("my own signing secret", "msg_1", 10, "{}")).toBe(`v1,${expected}`);
  });
});
