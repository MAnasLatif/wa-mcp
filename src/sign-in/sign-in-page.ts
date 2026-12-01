import { toString as qrCodeSvg } from "qrcode";
import type { AccountProblem, SignInState } from "../accounts/account-manager.js";
import { escapeHtml, page } from "../server/html-page.js";

/** The page loads itself again while a code can change, which needs no script. */
export const REFRESH_SECONDS = 10;

/** A QR code needs dark modules on a light ground in every theme, or phones cannot read it. */
const STYLE = `
.qr { background: #fff; padding: 16px; border-radius: 8px; width: min(100%, 320px); margin: 0 auto 20px; }
.qr svg { display: block; width: 100%; height: auto; }
.pairing { font: 600 2rem/1.2 ui-monospace, monospace; letter-spacing: .15em; text-align: center; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); padding: 16px; margin: 0 0 20px; overflow-wrap: anywhere; }
ol { padding-left: 1.4em; margin: 0 0 20px; }
li { margin: 4px 0; }
.success { border-left: 4px solid var(--accent); padding: 8px 12px; background: var(--panel); margin-bottom: 16px; }
`;

const PROBLEM_TEXT: Readonly<Record<AccountProblem, string>> = {
  signed_out: "WhatsApp signed this account out. Ask your AI client to connect it again.",
  sign_in_expired:
    "Nobody signed in in time. Ask your AI client to connect the account again for a new code.",
  conflict: "WhatsApp Web was opened elsewhere. Ask your AI client to connect the account again.",
  connection_lost:
    "The connection was lost. The server tries again by itself; ask your AI client for a new code.",
  start_failed:
    "WhatsApp Web could not be opened. The server tries again by itself; ask your AI client for a new code.",
};

/** Formats ABCD1234 as ABCD-1234, as WhatsApp shows it. */
export function formatPairingCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

function updating(expiresAt: Date): string {
  return `<p class="muted" role="status">This page updates every ${REFRESH_SECONDS} seconds. The link works until ${escapeHtml(expiresAt.toISOString())}, and stops once the account is signed in.</p>`;
}

/** The sign-in page of one account, for its current state. */
export async function signInPage(
  accountName: string,
  state: SignInState,
  expiresAt: Date,
): Promise<string> {
  const title = `Sign in ${accountName} to WhatsApp`;
  const heading = `<h1>${escapeHtml(title)}</h1>`;
  switch (state.kind) {
    case "connected":
      return page(
        title,
        `${heading}<div class="success" role="status">Signed in. The account is connected, and this link no longer works. You can close this page.</div>`,
      );
    case "disconnected":
      return page(
        title,
        `${heading}<div class="notice" role="alert">${escapeHtml(
          state.problem === undefined
            ? "The account is not connecting. Ask your AI client to connect it."
            : PROBLEM_TEXT[state.problem],
        )}</div>${updating(expiresAt)}`,
        { refreshSeconds: REFRESH_SECONDS, style: STYLE },
      );
    case "pending":
      return page(
        title,
        `${heading}<p>WhatsApp Web is starting, or checking the sign-in. The code appears here in a moment.</p>${updating(expiresAt)}`,
        { refreshSeconds: REFRESH_SECONDS, style: STYLE },
      );
    case "code": {
      if (state.pairingCode !== undefined) {
        const code = formatPairingCode(state.pairingCode);
        return page(
          title,
          `${heading}<p>Type this pairing code on the phone of the account:</p>
<p class="pairing" aria-label="Pairing code ${escapeHtml(code.split("").join(" "))}">${escapeHtml(code)}</p>
<ol><li>Open WhatsApp, then <strong>Linked devices</strong>.</li><li>Choose <strong>Link a device</strong>, then <strong>Link with phone number instead</strong>.</li><li>Type the code. WhatsApp replaces it about every three minutes, and this page shows the new one.</li></ol>${updating(expiresAt)}`,
          { refreshSeconds: REFRESH_SECONDS, style: STYLE },
        );
      }
      const svg = await qrCodeSvg(state.code, {
        type: "svg",
        errorCorrectionLevel: "M",
        margin: 2,
      });
      return page(
        title,
        `${heading}<p>Scan this QR code with the phone of the account:</p>
<div class="qr" role="img" aria-label="QR code to link WhatsApp. If you cannot scan it, ask your AI client for a pairing code.">${svg}</div>
<ol><li>Open WhatsApp, then <strong>Linked devices</strong>.</li><li>Choose <strong>Link a device</strong>, and point the camera at the code.</li><li>If this is the phone's own screen, ask your AI client for a pairing code instead.</li></ol>${updating(expiresAt)}`,
        { refreshSeconds: REFRESH_SECONDS, style: STYLE },
      );
    }
  }
}

export function unknownSignInPage(): string {
  return page(
    "Sign-in link",
    `<h1>This sign-in link no longer works</h1><p class="muted">It expired, the account is already signed in, or the server restarted. Ask your AI client for a new sign-in code.</p>`,
  );
}
