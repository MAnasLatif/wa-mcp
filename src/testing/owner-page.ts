import { request as httpRequest } from "node:http";
import { SECURITY_PREFIX } from "../accounts/security-messages.js";
import type { FakePort } from "./fake-whatsapp.js";

export interface Reply {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

export interface PageOptions {
  readonly method?: string;
  /** Form fields; pairs keep repeated names, such as several chats. */
  readonly form?: Record<string, string> | ReadonlyArray<readonly [string, string]>;
  readonly body?: string;
  readonly origin?: string;
  /** The session cookie that unlock returned, as name=value. */
  readonly cookie?: string;
}

/** Calls a page of the server as a browser on the public address would. */
export function page(url: string, serverPort: number, options: PageOptions = {}): Promise<Reply> {
  const body =
    options.body ??
    (options.form === undefined
      ? undefined
      : new URLSearchParams(
          Array.isArray(options.form)
            ? (options.form as ReadonlyArray<readonly [string, string]>).map(([name, value]) => [
                name,
                value,
              ])
            : Object.entries(options.form),
        ).toString());
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: "127.0.0.1",
        port: serverPort,
        path: target.pathname + target.search,
        method: options.method ?? (body === undefined ? "GET" : "POST"),
        headers: {
          host: target.host,
          ...(options.origin === undefined ? {} : { origin: options.origin }),
          ...(options.cookie === undefined ? {} : { cookie: options.cookie }),
          ...(body === undefined
            ? {}
            : {
                "content-type": "application/x-www-form-urlencoded",
                "content-length": String(Buffer.byteLength(body)),
              }),
        },
      },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
        });
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }),
        );
      },
    );
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

/** The PIN of the latest PIN message that the fake WhatsApp received, without its space. */
export function lastPin(port: FakePort): string {
  const text = [...port.sent]
    .reverse()
    .find((sent) => sent.text?.startsWith(`${SECURITY_PREFIX} PIN`))?.text;
  const match = /\*(\d{3}) (\d{3})\*/.exec(text ?? "");
  return match === null ? "" : `${match[1]}${match[2]}`;
}

/** The session cookie of a reply, as name=value. */
export function cookieOf(reply: Reply): string {
  const header = reply.headers["set-cookie"];
  const first = Array.isArray(header) ? header[0] : header;
  return first?.split(";")[0] ?? "";
}

async function until(check: () => boolean): Promise<void> {
  for (let tries = 0; tries < 100 && !check(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export interface UnlockOptions {
  /** Where the form posts, when not to the page itself. */
  readonly postTo?: string;
  /** Fields that each post of the page carries, such as the consent request. */
  readonly hidden?: Record<string, string>;
}

/**
 * Opens an owner page as the owner does: sends a PIN to the account's own chat, reads it there,
 * and types it. Returns the session cookie and the page that opened. The PIN message and its
 * deletion are taken out of the fake WhatsApp's record again, so that tests see only what the
 * page itself did.
 *
 * @throws when the page does not send a PIN
 */
export async function unlock(
  url: string,
  serverPort: number,
  port: FakePort,
  accountId: string,
  options: UnlockOptions = {},
): Promise<{ readonly cookie: string; readonly reply: Reply }> {
  const sentBefore = port.sent.length;
  const changesBefore = port.changes.length;
  // A test may have set how its own next send ends; the PIN must not use that up.
  const nextSend = port.nextSend;
  port.nextSend = "ok";
  const postTo = options.postTo ?? url;
  const hidden = options.hidden ?? {};
  const sent = await page(postTo, serverPort, {
    form: { ...hidden, pin_account: accountId, owner_check: "send_pin" },
  });
  if (sent.status !== 200) {
    throw new Error(`Send PIN answered ${sent.status}: ${sent.body.slice(0, 300)}`);
  }
  const reply = await page(postTo, serverPort, { form: { ...hidden, pin: lastPin(port) } });
  await until(() => port.changes.length > changesBefore);
  port.nextSend = nextSend;
  port.sent.splice(sentBefore);
  port.changes.splice(changesBefore);
  return { cookie: cookieOf(reply), reply };
}
