import { LOCAL_SIGN_IN_PATH } from "./local-sign-in.js";

export interface CommandIo {
  readonly env: NodeJS.ProcessEnv;
  readonly fetch: typeof fetch;
  readonly write: (text: string) => void;
}

interface Answer {
  readonly name?: string;
  readonly status?: string;
  readonly sign_in_url?: string;
  readonly expires_at?: string;
  readonly error?: string;
}

/**
 * Asks the running server, on this machine, for the sign-in page of an account, and prints it.
 * Run inside the container: `docker compose exec wa-mcp node dist/connect-account.js Personal`.
 *
 * @returns the exit code
 */
export async function connectAccount(args: readonly string[], io: CommandIo): Promise<number> {
  const name = args.join(" ").trim() || "Personal";
  const token = io.env["MCP_ACCESS_TOKEN"]?.trim();
  if (!token) {
    io.write("MCP_ACCESS_TOKEN is not set. Run this inside the wa-mcp container.\n");
    return 1;
  }
  const port = io.env["PORT"]?.trim() || "3000";
  let answer: Answer;
  let ok: boolean;
  try {
    const response = await io.fetch(`http://127.0.0.1:${port}${LOCAL_SIGN_IN_PATH}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ name }),
      signal: AbortSignal.timeout(30_000),
    });
    ok = response.ok;
    answer = (await response.json()) as Answer;
  } catch {
    io.write("The server did not answer. Check that it is running and healthy, then try again.\n");
    return 1;
  }
  if (!ok) {
    io.write(`${answer.error ?? "The server refused."}\n`);
    return 1;
  }
  if (answer.status === "connected") {
    io.write(`The account "${answer.name}" is already connected.\n`);
    return 0;
  }
  const until = answer.expires_at?.slice(11, 16) ?? "";
  io.write(
    `Open this page on a computer or a second screen, then on the phone open WhatsApp, Settings, Linked devices, Link a device, and scan the QR code:\n\n${answer.sign_in_url}\n\nIt works until ${until} UTC, for the account "${answer.name}".\n`,
  );
  return 0;
}
