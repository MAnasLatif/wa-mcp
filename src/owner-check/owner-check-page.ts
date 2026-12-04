import { escapeHtml } from "../server/html-page.js";
import { type CheckMode, clock } from "./owner-check.js";

/** The value of the button that asks for a PIN, under the name SEND_PIN_FIELD. */
export const SEND_PIN_FIELD = "owner_check";
export const SEND_PIN_VALUE = "send_pin";

/** Whether the owner pressed Send PIN, and not the page's own button. */
export function wantsPin(form: URLSearchParams): boolean {
  return form.get(SEND_PIN_FIELD) === SEND_PIN_VALUE;
}

/** What the owner typed to confirm. */
export function typedCredential(form: URLSearchParams): {
  readonly pin: string;
  readonly password: string;
} {
  return { pin: form.get("pin") ?? "", password: form.get("password") ?? "" };
}

/**
 * The part of a form with which the owner confirms: the accounts, with their numbers masked,
 * a button that sends a PIN to the chosen one's own chat, and the field for the PIN. Without a
 * reachable account, the owner password field, as before.
 */
export function confirmFields(mode: CheckMode): string {
  if (mode.kind === "password") {
    return `<p class="hint">${escapeHtml(mode.reason)}</p>
<label for="password">Owner password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required>`;
  }
  const only = mode.accounts.length === 1;
  const choices = mode.accounts
    .map((account) => {
      const checked = only || mode.sent?.accountId === account.accountId ? " checked" : "";
      return `<label class="choice"><input type="radio" name="pin_account" value="${escapeHtml(account.accountId)}"${checked}><span>${escapeHtml(account.name)}<small>${escapeHtml(account.masked)}</small></span></label>`;
    })
    .join("");
  const sent =
    mode.sent === undefined
      ? `<p class="hint">We send a PIN to your own chat ("Message yourself") in this WhatsApp. Nobody else, and no AI assistant, can read it there.</p>`
      : `<div class="success" role="status">PIN sent to your own chat in WhatsApp. It works until ${escapeHtml(clock(mode.sent.expiresAt.getTime()))} UTC.</div>`;
  return `<fieldset class="owner-check"><legend>Confirm with a PIN from your WhatsApp</legend>
${choices}
${sent}
<button type="submit" name="${SEND_PIN_FIELD}" value="${SEND_PIN_VALUE}" formnovalidate>${mode.sent === undefined ? "Send PIN" : "Send a new PIN"}</button>
<label for="pin">PIN</label>
<input id="pin" name="pin" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="6 digits">
</fieldset>`;
}

/** Rules for the fieldset, which every page with a confirm step adds. */
export const CONFIRM_STYLE = `
fieldset.owner-check{border:0;padding:0;margin:20px 0 0}
fieldset.owner-check legend{font-weight:600;padding:0 0 4px}
fieldset.owner-check>button{margin-top:12px;width:100%}
`;
