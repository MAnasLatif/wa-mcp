import { BAR_LOGO, ICON_LINKS } from "./brand.js";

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
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  // Keeps the address, which holds a token, from other sites. With "no-referrer", browsers send
  // "Origin: null" with every form post, also to this site, and the server refuses it.
  "referrer-policy": "same-origin",
  "cache-control": "no-store",
};

/**
 * One look for every page, in the spirit of WhatsApp so that it feels familiar: a green bar,
 * white cards on a grey-green ground, round avatars and large buttons. It follows the light or
 * dark theme of the device. Button colors keep a contrast of at least 4.5:1.
 */
const STYLE = `
:root{color-scheme:light dark;--bar:#008069;--bar-text:#fff;--bg:#f0f2f5;--card:#fff;--text:#111b21;--muted:#667781;--line:#e9edef;--btn:#008069;--btn-text:#fff;--link:#008069;--soft:#d9fdd3;--avatar:#dfe5e7;--avatar-text:#54656f;--danger:#c2002f}
@media (prefers-color-scheme:dark){:root{--bar:#202c33;--bar-text:#e9edef;--bg:#0b141a;--card:#111b21;--text:#e9edef;--muted:#8696a0;--line:#2a3942;--btn:#00a884;--btn-text:#111b21;--link:#00a884;--soft:#005c4b;--avatar:#2a3942;--avatar-text:#aebac1;--danger:#f15c6d}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.bar{background:var(--bar);color:var(--bar-text);padding:14px 16px;font-weight:600}
.bar span{display:flex;align-items:center;gap:10px;max-width:560px;margin:0 auto}
.bar .logo{flex:none;width:34px;height:34px;padding:2px;border-radius:50%;background:#fff}
main{max-width:560px;margin:16px auto;padding:20px 16px;background:var(--card);border-radius:12px;box-shadow:0 1px 2px #0b141a21}
footer{max-width:560px;margin:0 auto 24px;padding:0 16px;color:var(--muted);font-size:.8rem;text-align:center}
h1{font-size:1.3rem;margin:0 0 6px}
h2{font-size:1rem;margin:20px 0 8px;display:flex;align-items:center;gap:8px}
h2 b{display:inline-grid;place-items:center;width:24px;height:24px;border-radius:50%;background:var(--btn);color:var(--btn-text);font-size:.8rem}
p.muted,.hint{color:var(--muted);margin:0 0 16px;font-size:.95rem}
.hint{margin:6px 0 0;font-size:.85rem}
dl{margin:0 0 16px}
dt{color:var(--muted);font-size:.8rem;margin-top:10px}
dd{margin:2px 0 0;padding-bottom:10px;border-bottom:1px solid var(--line);white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext}
label{display:block;font-weight:600;margin:16px 0 6px}
input,select,textarea{width:100%;padding:12px;font:inherit;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--text)}
input:focus,select:focus,textarea:focus{outline:2px solid var(--btn);border-color:transparent}
label.choice{display:flex;align-items:center;gap:12px;font-weight:400;margin:0;padding:10px 2px;border-bottom:1px solid var(--line);overflow-wrap:anywhere;cursor:pointer}
label.choice input{width:22px;height:22px;flex:none;margin:0;accent-color:var(--btn)}
label.choice span{flex:1;min-width:0}
small{display:block;color:var(--muted);font-size:.85rem}
.avatar{flex:none!important;width:40px;height:40px;border-radius:50%;background:var(--avatar);color:var(--avatar-text);display:grid;place-items:center;font-weight:600}
details{margin:16px 0 0}
summary{color:var(--link);font-weight:600;cursor:pointer;padding:6px 0}
.actions{display:flex;flex-direction:column;gap:10px;margin-top:24px}
button{min-height:48px;padding:12px 16px;font:inherit;font-weight:600;border-radius:24px;border:1px solid var(--line);background:transparent;color:var(--link);cursor:pointer}
button.approve{background:var(--btn);border-color:var(--btn);color:var(--btn-text)}
button.danger{color:var(--danger);border-color:var(--danger)}
.notice,.success{padding:10px 12px;border-radius:8px;margin:0 0 16px}
.notice{border-left:4px solid var(--danger);background:var(--bg)}
.success{background:var(--soft)}
`;

/** The style that every page shares, for tests that keep it small. */
export const SHARED_STYLE = STYLE;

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
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">${refresh}<title>${escapeHtml(title)}</title>${ICON_LINKS}<style>${STYLE}${options.style ?? ""}</style></head><body><header class="bar"><span>${BAR_LOGO}WhatsApp MCP Server</span></header><main>${body}</main><footer>A private page of your own server. Check the address before you type your password.</footer></body></html>`;
}

/** The first letter of a name, for a round avatar, as WhatsApp shows chats without a photo. */
export function avatar(name: string): string {
  const letter = [...name.trim()][0]?.toUpperCase() ?? "?";
  return `<span class="avatar" aria-hidden="true">${escapeHtml(/[\p{L}\p{N}]/u.test(letter) ? letter : "#")}</span>`;
}
