import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { escapeHtml, page } from "../server/html-page.js";
import { type CheckMode, clock, SESSION_LIFETIME_MS } from "./owner-check.js";

/** The value of the button that asks for a PIN, under the name SEND_PIN_FIELD. */
export const SEND_PIN_FIELD = "owner_check";
export const SEND_PIN_VALUE = "send_pin";

/** Whether the owner pressed Send PIN. */
export function wantsPin(form: URLSearchParams): boolean {
  return form.get(SEND_PIN_FIELD) === SEND_PIN_VALUE;
}

/** Whether the owner typed a PIN to open the page. */
export function typedPin(form: URLSearchParams): string | undefined {
  return form.has("pin") ? (form.get("pin") ?? "") : undefined;
}

/**
 * The name of the session cookie of one link. Each link has its own, so that two pages open in
 * one browser keep their sessions apart. The name shows nothing of the link's token.
 */
function cookieName(key: string): string {
  return `wa_owner_${createHash("sha256").update(key).digest("base64url").slice(0, 12)}`;
}

/** The session that the browser sent for a link, if any. */
export function sessionOf(request: IncomingMessage, key: string): string | undefined {
  const name = cookieName(key);
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const [cookie, ...value] = part.trim().split("=");
    if (cookie === name) {
      return value.join("=");
    }
  }
  return undefined;
}

/**
 * The cookie that keeps a page open for the browser that typed the right PIN. Scripts cannot
 * read it, it travels only over HTTPS (browsers also accept it on localhost), only to the page's
 * own path, and never with a request that another site starts.
 */
export function sessionCookie(key: string, session: string, path: string): string {
  return `${cookieName(key)}=${session}; Path=${path}; Max-Age=${SESSION_LIFETIME_MS / 1000}; HttpOnly; Secure; SameSite=Strict`;
}

/** What the PIN step of a page says, and the form fields it keeps. */
export interface GateView {
  /** The page's title, such as "Add a webhook". */
  readonly title: string;
  /** One sentence on what the page opens, without anything from WhatsApp. */
  readonly intro: string;
  readonly mode: CheckMode;
  readonly message?: string;
  /** Hidden fields that the page needs on every post, such as a request ID. */
  readonly hidden?: Readonly<Record<string, string>>;
  /** Where the form posts, when not to the page itself. */
  readonly action?: string;
  /** A button that ends the request without a PIN, such as Don't allow. */
  readonly cancel?: { readonly name: string; readonly value: string; readonly label: string };
}

/**
 * The accounts, with their numbers masked, and a Send PIN button. Once a PIN is sent, the PIN
 * field and Open come first, so that Enter in the field opens the page and sends no new PIN.
 */
function pinFields(mode: CheckMode & { kind: "pin" }): string {
  const only = mode.accounts.length === 1;
  const choices = mode.accounts
    .map((account) => {
      const checked = only || mode.sent?.accountId === account.accountId ? " checked" : "";
      return `<label class="choice"><input type="radio" name="pin_account" value="${escapeHtml(account.accountId)}"${checked}><span>${escapeHtml(account.name)}<small>${escapeHtml(account.masked)}</small></span></label>`;
    })
    .join("");
  if (mode.sent === undefined) {
    return `<fieldset class="owner-check"><legend>Get a PIN in your WhatsApp</legend>
${choices}
<p class="hint">We send a PIN to your own chat ("Message yourself") in this WhatsApp. Nobody else, and no AI assistant, can read it there.</p>
<button class="approve" type="submit" name="${SEND_PIN_FIELD}" value="${SEND_PIN_VALUE}">Send PIN</button>
</fieldset>`;
  }
  return `<div class="success" role="status">PIN sent to your own chat ("Message yourself") in WhatsApp. It works until ${escapeHtml(clock(mode.sent.expiresAt.getTime()))} UTC.</div>
<label for="pin">PIN</label>
<input id="pin" name="pin" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="6 digits" autofocus>
<div class="actions"><button class="approve" type="submit">Open</button></div>
<details><summary>No PIN arrived?</summary>
<fieldset class="owner-check">
${choices}
<button type="submit" name="${SEND_PIN_FIELD}" value="${SEND_PIN_VALUE}">Send a new PIN</button>
</fieldset></details>`;
}

/**
 * The only thing an owner link shows before the right PIN: what kind of page it is and how to
 * get the PIN. Chats, accounts to choose, permissions and actions appear only after it, so a
 * client or anyone else who has the link learns nothing from it.
 */
export function gatePage(view: GateView): string {
  const notice =
    view.message === undefined
      ? ""
      : `<div class="notice" role="alert">${escapeHtml(view.message)}</div>`;
  const hidden = Object.entries(view.hidden ?? {})
    .map(
      ([name, value]) =>
        `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`,
    )
    .join("");
  const fields =
    view.mode.kind === "pin"
      ? pinFields(view.mode)
      : `<p class="hint">No WhatsApp account is connected, so no PIN can be sent. Connect an account first, then open this link again.</p>`;
  const cancel =
    view.cancel === undefined
      ? ""
      : `<div class="actions"><button type="submit" name="${escapeHtml(view.cancel.name)}" value="${escapeHtml(view.cancel.value)}">${escapeHtml(view.cancel.label)}</button></div>`;
  return page(
    view.title,
    `<h1>${escapeHtml(view.title)}</h1>
<p class="muted">${escapeHtml(view.intro)} First confirm that it is you.</p>
${notice}<form method="post"${view.action === undefined ? "" : ` action="${escapeHtml(view.action)}"`}>
${hidden}${fields}
${cancel}
</form>`,
    { style: GATE_STYLE },
  );
}

const GATE_STYLE = `
fieldset.owner-check{border:0;padding:0;margin:20px 0 0}
fieldset.owner-check legend{font-weight:600;padding:0 0 4px}
fieldset.owner-check>button{margin-top:12px;width:100%}
label.choice small{display:block;color:var(--muted);font-size:.85rem}
`;
