import type { AccountSummary } from "../accounts/account-manager.js";
import { escapeHtml, page } from "../server/html-page.js";

export interface ConsentView {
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
`;

function choice(
  type: "checkbox" | "radio",
  name: string,
  value: string,
  label: string,
  checked: boolean,
): string {
  return `<label class="choice"><input type="${type}" name="${name}" value="${escapeHtml(value)}"${checked ? " checked" : ""}><span>${escapeHtml(label)}</span></label>`;
}

/**
 * The page on which the owner decides what a client may do. The choices start with no account
 * and without managing, also when the client asks for it, so that nothing is shared and no
 * extra power is given by pressing Enter (#91).
 */
export function consentPage(view: ConsentView, message?: string): string {
  const notice =
    message === undefined ? "" : `<div class="notice" role="alert">${escapeHtml(message)}</div>`;
  const accounts = view.accounts
    .map(({ id, name }) => choice("checkbox", "account", id, name, false))
    .join("");
  const options = view.accounts
    .map(({ id, name }) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`)
    .join("");
  return page(
    "Connect a client to WhatsApp",
    `<h1>Connect ${escapeHtml(view.clientName)}?</h1>
<p class="muted">An AI app wants to use your WhatsApp accounts. It chose this name itself. After your decision, your browser goes to <strong>${escapeHtml(view.redirectHost)}</strong>. Continue only if you just connected it yourself.</p>
${notice}<form method="post" action="/oauth/authorize">
<input type="hidden" name="request" value="${escapeHtml(view.requestId)}">
<fieldset><legend>Accounts it may use</legend>
${accounts}${choice("checkbox", "account", "all", "All accounts, also those added later", false)}</fieldset>
<fieldset><legend>What it may do</legend>
${choice("radio", "level", "read", "Read chats, contacts and files", !view.wantsWrite)}
${choice("radio", "level", "write", "Read, send and change. Risky actions still need your approval each time", view.wantsWrite)}
</fieldset>
<fieldset><legend>Extra power (optional)</legend>
${choice("checkbox", "manage", "yes", "Manage: add, sign in and remove WhatsApp accounts, manage webhooks, and disconnect other clients", false)}
<p class="hint">${view.wantsManage ? "This app asks for it. " : ""}Allow it only for an app that you fully trust; most apps need only reading or sending.</p></fieldset>
<fieldset><legend>Account that it reads when it names none</legend>
<select name="default_account" aria-label="Default account for reading"><option value="">None</option>${options}</select></fieldset>
<label for="password">Owner password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required>
<div class="actions">
<button class="approve" type="submit" name="decision" value="approve">Allow</button>
<button type="submit" name="decision" value="deny" formnovalidate>Deny</button>
</div>
</form>`,
    { style: STYLE },
  );
}

/** For a request that must not be answered with a redirect, because its target is not trusted. */
export function oauthErrorPage(message: string): string {
  return page(
    "Connect a client to WhatsApp",
    `<h1>This client cannot be connected</h1><p>${escapeHtml(message)}</p>`,
  );
}
