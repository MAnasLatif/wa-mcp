import type { AccountSummary } from "../accounts/account-manager.js";
import { CONFIRM_STYLE } from "../owner-check/owner-check-page.js";
import { escapeHtml, page } from "../server/html-page.js";

export interface ConsentView {
  /** The confirm step: a PIN from WhatsApp, or the owner password. */
  readonly confirm: string;
  readonly requestId: string;
  readonly clientName: string;
  /** Where the browser goes afterwards, so that the owner can recognize the client. */
  readonly redirectHost: string;
  readonly accounts: readonly AccountSummary[];
  readonly wantsWrite: boolean;
  readonly wantsManage: boolean;
}

const STYLE = `
fieldset{border:0;padding:0;margin:20px 0 0}
legend{font-weight:600;padding:0 0 4px}
label.choice small{display:block;color:var(--muted);font-size:.85rem}
${CONFIRM_STYLE}`;

function choice(
  type: "checkbox" | "radio",
  name: string,
  value: string,
  label: string,
  options: { readonly checked?: boolean; readonly detail?: string; readonly required?: boolean },
): string {
  const detail = options.detail === undefined ? "" : `<small>${escapeHtml(options.detail)}</small>`;
  return `<label class="choice"><input type="${type}" name="${name}" value="${escapeHtml(value)}"${options.checked === true ? " checked" : ""}${options.required === true ? " required" : ""}><span>${escapeHtml(label)}${detail}</span></label>`;
}

/**
 * The accounts, chosen in one place. The only account is chosen already, since the other answer
 * is to deny; with several, none is (#91, #120). The server works out the account that the
 * client reads by default, so the page does not ask for it.
 */
function accountChoices(accounts: readonly AccountSummary[]): string {
  if (accounts.length === 0) {
    return `<p class="hint">No WhatsApp account is added yet. It may use the accounts that you add later.</p>`;
  }
  const [only] = accounts;
  if (accounts.length === 1 && only !== undefined) {
    return choice("checkbox", "account", only.id, only.name, { checked: true });
  }
  return `${accounts.map(({ id, name }) => choice("checkbox", "account", id, name, {})).join("")}${choice("checkbox", "account", "all", "All of them, and accounts added later", {})}`;
}

/**
 * The page on which the owner decides what an app may do, in plain words. Reading and sending
 * both start unchosen, so that the owner picks one, and managing stays unchosen under More
 * options, also when the app asks for it, so that pressing Enter gives no extra power (#91).
 */
export function consentPage(view: ConsentView, message?: string): string {
  const name = escapeHtml(view.clientName);
  const notice =
    message === undefined ? "" : `<div class="notice" role="alert">${escapeHtml(message)}</div>`;
  return page(
    "Connect an app to WhatsApp",
    `<h1>Let ${name} use your WhatsApp?</h1>
<p class="muted">Continue only if you are connecting ${name} yourself right now. Afterwards you go back to <strong>${escapeHtml(view.redirectHost)}</strong>.</p>
${notice}<form method="post" action="/oauth/authorize">
<input type="hidden" name="request" value="${escapeHtml(view.requestId)}">
<fieldset><legend>Which WhatsApp</legend>
${accountChoices(view.accounts)}</fieldset>
<fieldset><legend>What may it do?</legend>
${choice("radio", "level", "read", "Only read", { detail: "Read chats, contacts and files. It cannot send anything.", required: true })}
${choice("radio", "level", "write", "Read and send", { detail: "Also send and change messages. Deleting, writing to someone new or to many people still needs your approval each time." })}
${view.wantsWrite ? `<p class="hint">${name} asks to send.</p>` : ""}</fieldset>
<details${view.wantsManage ? " open" : ""}><summary>More options</summary>
${choice("checkbox", "manage", "yes", "Also manage", { detail: "Add and remove WhatsApp accounts, webhooks and other connected apps. It then gets all accounts. Only for an app you fully trust." })}
${view.wantsManage ? `<p class="hint">${name} asks for it. Most apps need only reading or sending.</p>` : ""}</details>
${view.confirm}
<div class="actions">
<button class="approve" type="submit" name="decision" value="approve">Allow</button>
<button type="submit" name="decision" value="deny" formnovalidate>Don't allow</button>
</div>
</form>`,
    { style: STYLE },
  );
}

/** For a request that must not be answered with a redirect, because its target is not trusted. */
export function oauthErrorPage(message: string): string {
  return page(
    "Connect an app to WhatsApp",
    `<h1>This app cannot be connected</h1><p>${escapeHtml(message)}</p>`,
  );
}
