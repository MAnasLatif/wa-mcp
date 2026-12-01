import type { ApprovalStatus, ApprovalSummary } from "./approval-store.js";

/** Escapes text for HTML, so that a name or a message from WhatsApp cannot become markup. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** No script, no outside resources, no framing, and forms only to this page. */
export const PAGE_HEADERS: Readonly<Record<string, string>> = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
};

const STYLE = `
:root { color-scheme: light dark; --text: #1f2328; --muted: #59636e; --line: #d1d9e0; --bg: #ffffff; --panel: #f6f8fa; --accent: #1a7f37; --danger: #cf222e; }
@media (prefers-color-scheme: dark) { :root { --text: #e6edf3; --muted: #9198a1; --line: #3d444d; --bg: #0d1117; --panel: #151b23; --accent: #3fb950; --danger: #f85149; } }
* { box-sizing: border-box; }
body { margin: 0; padding: 24px 16px; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 560px; margin: 0 auto; }
h1 { font-size: 1.3rem; margin: 0 0 4px; }
p.muted { color: var(--muted); margin: 0 0 20px; }
dl { margin: 0 0 20px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); padding: 12px 16px; }
dt { color: var(--muted); font-size: .85rem; margin-top: 8px; }
dt:first-child { margin-top: 0; }
dd { margin: 2px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; unicode-bidi: plaintext; }
label { display: block; font-weight: 600; margin-bottom: 6px; }
input { width: 100%; padding: 10px; font: inherit; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--text); }
.actions { display: flex; gap: 12px; margin-top: 16px; flex-wrap: wrap; }
button { flex: 1; min-width: 140px; padding: 10px 16px; font: inherit; font-weight: 600; border-radius: 6px; border: 1px solid var(--line); cursor: pointer; background: var(--panel); color: var(--text); }
button.approve { background: var(--accent); border-color: var(--accent); color: #fff; }
.notice { border-left: 4px solid var(--danger); padding: 8px 12px; background: var(--panel); margin-bottom: 16px; }
`;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

function details(summary: ApprovalSummary): string {
  const rows = [["Account", summary.account] as const, ...summary.details]
    .map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`)
    .join("");
  return `<dl>${rows}</dl>`;
}

/** The page on which the owner approves or declines, with the exact action. */
export function approvalForm(
  view: ApprovalStatus & { readonly summary: ApprovalSummary },
  message?: string,
): string {
  const notice = message === undefined ? "" : `<div class="notice">${escapeHtml(message)}</div>`;
  return page(
    "Approve a WhatsApp action",
    `<h1>${escapeHtml(view.summary.title)}</h1>
<p class="muted">An AI client asked for this. It runs once, exactly as shown, only if you approve. This request expires at ${escapeHtml(view.expiresAt)}.</p>
${notice}${details(view.summary)}
<form method="post">
<label for="password">Owner password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required>
<div class="actions">
<button class="approve" type="submit" name="decision" value="approve">Approve</button>
<button type="submit" name="decision" value="decline" formnovalidate>Decline</button>
</div>
</form>`,
  );
}

const STATE_TEXT: Readonly<Record<string, string>> = {
  done: "Approved and done.",
  failed: "Approved, but it failed.",
  declined: "Declined. Nothing was done.",
  expired: "This request expired. Nothing was done.",
  locked: "Locked after too many wrong passwords. Nothing was done.",
  running: "Approved. It is running now.",
};

/** The page after a decision, or for a request that no longer waits. */
export function approvalResult(status: ApprovalStatus): string {
  const result =
    status.result === undefined
      ? ""
      : `<dl><dt>Result</dt><dd>${escapeHtml(JSON.stringify(status.result, null, 2))}</dd></dl>`;
  return page(
    "WhatsApp action",
    `<h1>${escapeHtml(status.title)}</h1><p class="muted">${escapeHtml(STATE_TEXT[status.state] ?? "")}</p>${result}<p class="muted">You can close this page. The AI client reads the result with wa_get_approval.</p>`,
  );
}

export function notFoundPage(): string {
  return page(
    "Not found",
    `<h1>This approval link is unknown</h1><p class="muted">It may have expired, or the server restarted. Ask the AI client to request the action again.</p>`,
  );
}

export function unavailablePage(): string {
  return page(
    "Approvals are off",
    `<h1>Approvals are off</h1><p class="muted">Set OWNER_PASSWORD on the server to approve actions.</p>`,
  );
}
