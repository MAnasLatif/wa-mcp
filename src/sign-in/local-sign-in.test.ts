import { request as httpRequest } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Harness, startHarness } from "../testing/tool-harness.js";
import { connectAccount } from "./connect-command.js";
import { LOCAL_SIGN_IN_PATH } from "./local-sign-in.js";

const TOKEN = "test-token-".padEnd(64, "x");

interface Reply {
  readonly status: number;
  readonly body: string;
}

function post(
  port: number,
  options: { headers?: Record<string, string>; body?: string; method?: string } = {},
): Promise<Reply> {
  const body = options.body ?? JSON.stringify({ name: "Work" });
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: LOCAL_SIGN_IN_PATH,
        method: options.method ?? "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
          ...options.headers,
        },
      },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
        });
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body: text }));
      },
    );
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

describe("connecting an account from the server", () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = await startHarness();
  });

  afterEach(async () => {
    await harness.stop();
  });

  it("gives a sign-in link to a call from this machine with the access token", async () => {
    const reply = await post(harness.server.port);

    expect(reply.status).toBe(200);
    const answer = JSON.parse(reply.body) as Record<string, string>;
    expect(answer).toMatchObject({ name: "Work", status: "waiting_for_sign_in" });
    expect(answer["sign_in_url"]).toMatch(/^http:\/\/localhost\/sign-in\/[\w-]{43}$/);
    expect((await harness.call("wa_list_accounts")).data["accounts"]).toEqual([
      expect.objectContaining({ id: answer["account_id"], name: "Work" }),
    ]);
    // Asking again for the same name uses the same account.
    const again = JSON.parse((await post(harness.server.port)).body) as Record<string, string>;
    expect(again["account_id"]).toBe(answer["account_id"]);
    expect(harness.logs()).not.toContain(answer["sign_in_url"]);
  });

  it("refuses a wrong token, another method, a forwarded call and a bad name", async () => {
    const { port } = harness.server;

    expect((await post(port, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    expect((await post(port, { method: "GET", body: "" })).status).toBe(405);
    for (const header of ["x-forwarded-for", "forwarded", "x-real-ip"]) {
      expect((await post(port, { headers: { [header]: "203.0.113.7" } })).status).toBe(404);
    }
    expect((await post(port, { body: JSON.stringify({ name: "x".repeat(300) }) })).status).toBe(
      400,
    );
    expect((await harness.call("wa_list_accounts")).data["accounts"]).toEqual([]);
  });

  it("says when the account is connected already", async () => {
    await harness.connected("Personal");

    const reply = await post(harness.server.port, { body: "not json" });

    expect(JSON.parse(reply.body)).toMatchObject({ name: "Personal", status: "connected" });
  });

  it("prints the link with the command, and explains each problem", async () => {
    let output = "";
    const io = (env: NodeJS.ProcessEnv, fetcher: typeof fetch = fetch) => ({
      env,
      fetch: fetcher,
      write: (text: string) => {
        output += text;
      },
    });
    const env = { MCP_ACCESS_TOKEN: TOKEN, PORT: String(harness.server.port) };

    expect(await connectAccount(["My", "phone"], io(env))).toBe(0);
    expect(output).toMatch(/Link a device.*\n\nhttp:\/\/localhost\/sign-in\/[\w-]{43}\n\n/s);
    expect(output).toContain('for the account "My phone"');

    output = "";
    await harness.connected();
    expect(await connectAccount([], io(env))).toBe(0);
    expect(output).toBe('The account "Personal" is already connected.\n');

    output = "";
    expect(await connectAccount([], io({ PORT: "1" }))).toBe(1);
    expect(output).toContain("MCP_ACCESS_TOKEN is not set");

    output = "";
    expect(await connectAccount([], io({ ...env, MCP_ACCESS_TOKEN: "wrong" }))).toBe(1);
    expect(output).toBe("The access token is wrong.\n");

    output = "";
    const failing = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    expect(await connectAccount([], io(env, failing))).toBe(1);
    expect(output).toContain("The server did not answer");

    output = "";
    const refusing = (async () => new Response("{}", { status: 500 })) as unknown as typeof fetch;
    expect(await connectAccount([], io(env, refusing))).toBe(1);
    expect(output).toBe("The server refused.\n");
  });
});
