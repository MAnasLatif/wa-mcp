/** The shell of the server's own pages: no script, no outside resources and no framing. */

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
  // Keeps the address, which holds a token, from other sites. With "no-referrer", browsers send
  // "Origin: null" with every form post, also to this site, and the server refuses it.
  "referrer-policy": "same-origin",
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

export interface PageOptions {
  /** Loads the page again after this many seconds, which needs no script. */
  readonly refreshSeconds?: number;
  /** More rules, for parts that only one page has. */
  readonly style?: string;
}

/** A whole page around the given body, which the caller has escaped. */
export function page(title: string, body: string, options: PageOptions = {}): string {
  const refresh =
    options.refreshSeconds === undefined
      ? ""
      : `<meta http-equiv="refresh" content="${options.refreshSeconds}">`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">${refresh}<title>${escapeHtml(title)}</title><style>${STYLE}${options.style ?? ""}</style></head><body><main>${body}</main></body></html>`;
}
