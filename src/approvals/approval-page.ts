import { escapeHtml, page } from "../server/html-page.js";
import type { ApprovalStatus, ApprovalSummary } from "./approval-store.js";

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
