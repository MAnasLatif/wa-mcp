import { toString as qrCodeSvg } from "qrcode";
import type { AccountProblem, SignInState } from "../accounts/account-manager.js";
import { escapeHtml, page } from "../server/html-page.js";

/** The page loads itself again while a code can change, which needs no script. */
export const REFRESH_SECONDS = 10;

/** A QR code needs dark modules on a light ground in every theme, or phones cannot read it. */
const STYLE = `
.qr{background:#fff;padding:12px;border-radius:12px;width:min(100%,300px);margin:8px auto 16px;border:1px solid var(--line)}
.qr svg{display:block;width:100%;height:auto}
.pairing{font:600 2rem/1.2 ui-monospace,monospace;letter-spacing:.15em;text-align:center;border-radius:12px;background:var(--bg);padding:16px;margin:8px 0 16px;overflow-wrap:anywhere}
ol{padding-left:1.4em;margin:0 0 16px}
li{margin:6px 0}
.center{text-align:center}
`;

const PROBLEM_TEXT: Readonly<Record<AccountProblem, string>> = {
  signed_out: "WhatsApp signed this account out. Ask your AI assistant to connect it again.",
  sign_in_expired:
    "Nobody scanned the code in time. Ask your AI assistant to connect the account again for a new code.",
  conflict:
    "WhatsApp Web was opened elsewhere. Ask your AI assistant to connect the account again.",
  connection_lost:
    "The connection was lost. The server tries again by itself; ask your AI assistant for a new code.",
  start_failed:
    "WhatsApp Web could not be opened. The server tries again by itself; ask your AI assistant for a new code.",
};

/** Formats ABCD1234 as ABCD-1234, as WhatsApp shows it. */
export function formatPairingCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/** How long the link still works, in whole minutes, with the exact time for machines. */
function updating(expiresAt: Date, now: number): string {
  const minutes = Math.max(1, Math.ceil((expiresAt.getTime() - now) / 60_000));
  return `<p class="muted center" role="status">Keep this page open. It updates by itself every ${REFRESH_SECONDS} seconds. The link works for <time datetime="${escapeHtml(expiresAt.toISOString())}">${minutes} more minutes</time>.</p>`;
}

const STEPS_QR = `<ol><li>Open <strong>WhatsApp</strong> on the phone of this account.</li><li>Tap <strong>Settings</strong> or the menu, then <strong>Linked devices</strong>.</li><li>Tap <strong>Link a device</strong> and point the camera at the code.</li></ol>`;

const STEPS_PAIRING = `<ol><li>Open <strong>WhatsApp</strong>, then <strong>Linked devices</strong>.</li><li>Tap <strong>Link a device</strong>, then <strong>Link with phone number instead</strong>.</li><li>Type the code. If it changes, type the new one shown here.</li></ol>`;

/** The sign-in page of one account, for its current state. */
export async function signInPage(
  accountName: string,
  state: SignInState,
  expiresAt: Date,
  now: number = Date.now(),
): Promise<string> {
  const title = `Link ${accountName} to WhatsApp`;
  const heading = `<h1>${escapeHtml(title)}</h1>`;
  const refreshing = { refreshSeconds: REFRESH_SECONDS, style: STYLE };
  switch (state.kind) {
    case "connected":
      return page(
        title,
        `${heading}<div class="success" role="status"><strong>Signed in. Sign-in complete.</strong><br>${escapeHtml(accountName)} is connected. You can close this page and go back to your AI assistant.</div>`,
      );
    case "disconnected":
      return page(
        title,
        `${heading}<div class="notice" role="alert">${escapeHtml(
          state.problem === undefined
            ? "The account is not connecting. Ask your AI assistant to connect it."
            : PROBLEM_TEXT[state.problem],
        )}</div>${updating(expiresAt, now)}`,
        refreshing,
      );
    case "pending":
      return page(
        title,
        state.scanned === true
          ? `${heading}<div class="success" role="status"><strong>Scan complete.</strong><br>Signing in now. This can take a minute; keep this page open.</div>${updating(expiresAt, now)}`
          : `${heading}<p>WhatsApp Web is starting. The code appears here in a moment.</p>${updating(expiresAt, now)}`,
        refreshing,
      );
    case "code": {
      if (state.pairingCode !== undefined) {
        const code = formatPairingCode(state.pairingCode);
        return page(
          title,
          `${heading}<p class="muted">Type this code on the phone of the account:</p>
<p class="pairing" aria-label="Pairing code ${escapeHtml(code.split("").join(" "))}">${escapeHtml(code)}</p>
${STEPS_PAIRING}${updating(expiresAt, now)}`,
          refreshing,
        );
      }
      const svg = await qrCodeSvg(state.code, {
        type: "svg",
        errorCorrectionLevel: "M",
        margin: 2,
      });
      return page(
        title,
        `${heading}<p class="muted">Scan this code with the phone of the account.</p>
<div class="qr" role="img" aria-label="QR code to link WhatsApp. If you cannot scan it, ask your AI assistant for a pairing code.">${svg}</div>
${STEPS_QR}<p class="muted">The code changes by itself every few seconds; this page always shows the newest one. If this page is on the same phone, ask your AI assistant for a pairing code instead.</p>${updating(expiresAt, now)}`,
        refreshing,
      );
    }
  }
}

export function unknownSignInPage(): string {
  return page(
    "Sign-in link",
    `<h1>This sign-in link no longer works</h1><p class="muted">It expired, the account is already signed in, or the server restarted. Ask your AI assistant for a new sign-in link.</p>`,
  );
}
