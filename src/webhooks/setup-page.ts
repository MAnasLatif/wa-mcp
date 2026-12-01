import { escapeHtml, page } from "../server/html-page.js";
import type { Webhook } from "./webhook-store.js";

/** Rules for the parts that only this page has. */
const STYLE = `
.field { margin-bottom: 16px; }
fieldset { border: 1px solid var(--line); border-radius: 8px; margin: 0 0 16px; padding: 8px 16px 12px; }
legend { font-weight: 600; padding: 0 4px; }
label.choice { display: flex; align-items: center; gap: 8px; font-weight: 400; margin: 6px 0; overflow-wrap: anywhere; }
label.choice input { width: auto; flex: none; margin: 0; }
.chats { max-height: 320px; overflow: auto; border-top: 1px solid var(--line); margin-top: 8px; padding-top: 4px; }
h2 { font-size: 1rem; margin: 12px 0 4px; }
textarea { width: 100%; min-height: 80px; padding: 10px; font: inherit; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--text); }
.hint { color: var(--muted); font-size: .85rem; margin: 4px 0 0; }
code { overflow-wrap: anywhere; }
button.danger { background: var(--danger); border-color: var(--danger); color: #fff; }
`;

export interface ChatOption {
  readonly id: string;
  readonly name: string;
  readonly isGroup: boolean;
}

export interface FormValues {
  readonly name: string;
  readonly url: string;
  readonly allChats: boolean;
  readonly selected: ReadonlySet<string>;
  /** IDs typed by hand, one per line, as the owner typed them. */
  readonly otherChats: string;
  /** Headers as the owner typed them, one per line. */
  readonly headers: string;
}

export interface FormView {
  readonly isNew: boolean;
  readonly accountName: string;
  readonly expiresAt: string;
  readonly values: FormValues;
  /** The chats to choose from, or undefined when the account is not connected. */
  readonly chats: readonly ChatOption[] | undefined;
  /** What a webhook that is changed already has, without values. */
  readonly current?: { readonly headerNames: readonly string[]; readonly signed: boolean };
  readonly message?: string;
}

function notice(message: string | undefined): string {
  return message === undefined ? "" : `<div class="notice">${escapeHtml(message)}</div>`;
}

function checkbox(chat: ChatOption, selected: ReadonlySet<string>): string {
  const checked = selected.has(chat.id) ? " checked" : "";
  return `<label class="choice"><input type="checkbox" name="chat" value="${escapeHtml(chat.id)}"${checked}><span>${escapeHtml(chat.name)}</span></label>`;
}

function chatList(view: FormView): string {
  if (view.chats === undefined) {
    return `<p class="hint">The account is not connected, so its chats cannot be listed. Connect it and ask for a new link, or type the chat IDs below.</p>`;
  }
  const groups = view.chats.filter((chat) => chat.isGroup);
  const people = view.chats.filter((chat) => !chat.isGroup);
  const section = (title: string, chats: readonly ChatOption[]) =>
    chats.length === 0
      ? ""
      : `<h2>${title} (${chats.length})</h2>${chats.map((chat) => checkbox(chat, view.values.selected)).join("")}`;
  return `<div class="chats">${section("Groups", groups)}${section("Contacts", people)}</div>`;
}

function currentAuth(view: FormView): string {
  if (view.current === undefined) {
    return "";
  }
  const names =
    view.current.headerNames.length === 0 ? "none" : view.current.headerNames.join(", ");
  return `<p class="hint">Now: headers ${escapeHtml(names)}; ${view.current.signed ? "signed with your secret" : "not signed"}. Leave the fields empty to keep them.</p>
<label class="choice"><input type="checkbox" name="remove_headers" value="yes"><span>Remove all headers</span></label>
<label class="choice"><input type="checkbox" name="remove_secret" value="yes"><span>Stop signing</span></label>`;
}

/** The page on which the owner adds or changes a webhook. Every value is shown as text. */
export function setupForm(view: FormView): string {
  const { values } = view;
  const title = view.isNew ? "Add a webhook" : "Change a webhook";
  const allChecked = values.allChats ? " checked" : "";
  const someChecked = values.allChats ? "" : " checked";
  const remove = view.isNew
    ? ""
    : `<button class="danger" type="submit" name="action" value="delete" formnovalidate>Delete webhook</button>`;
  return page(
    title,
    `<h1>${title}</h1>
<p class="muted">For the WhatsApp account ${escapeHtml(view.accountName)}. New messages from the chosen chats are sent to your web address. This page works once, until ${escapeHtml(view.expiresAt)}.</p>
${notice(view.message)}
<form method="post">
<div class="field"><label for="name">Name</label><input id="name" name="name" maxlength="60" required placeholder="For example: Orders" value="${escapeHtml(values.name)}"></div>
<div class="field"><label for="url">Web address</label><input id="url" name="url" type="url" maxlength="2048" required placeholder="https://example.com/whatsapp" value="${escapeHtml(values.url)}"><p class="hint">Your system receives each new message here. It must start with https://.</p></div>
<fieldset><legend>How your system knows it is us (optional)</legend>
<label for="headers" style="margin-top:4px">Headers</label>
<textarea id="headers" name="headers" placeholder="Authorization: Bearer your-token">${escapeHtml(values.headers)}</textarea>
<p class="hint">One per line, as Name: value. Every call carries them.</p>
<label for="secret" style="margin-top:12px">Signing secret</label>
<input id="secret" name="secret" type="password" autocomplete="off" maxlength="256">
<p class="hint">If you give one, every call is signed with it as Standard Webhooks describes.</p>
${currentAuth(view)}
</fieldset>
<fieldset><legend>Chats (optional)</legend>
<label class="choice"><input type="radio" name="chats" value="selected"${someChecked}><span>Only the chats chosen here or later</span></label>
<label class="choice"><input type="radio" name="chats" value="all"${allChecked}><span>All chats of this account</span></label>
${chatList(view)}
<label for="other_chats" style="margin-top:12px">Other chat IDs</label>
<textarea id="other_chats" name="other_chats" placeholder="923001234567@c.us">${escapeHtml(values.otherChats)}</textarea>
<p class="hint">You can also choose chats later by asking your AI assistant.</p>
</fieldset>
<div class="field"><label for="password">Owner password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required></div>
<div class="actions">
<button class="approve" type="submit" name="action" value="save">Save webhook</button>
${remove}
</div>
</form>`,
    { style: STYLE },
  );
}

/** The page after saving. Header values and the secret are never shown again. */
export function savedPage(webhook: Webhook, isNew: boolean): string {
  const chats = webhook.allChats
    ? "All chats"
    : webhook.chats.length === 0
      ? "None yet. Ask your AI assistant to add contacts or groups."
      : `${webhook.chats.length} chosen chats`;
  const headers = webhook.headerNames.length === 0 ? "None" : webhook.headerNames.join(", ");
  return page(
    isNew ? "Webhook added" : "Webhook changed",
    `<h1>${isNew ? "Webhook added" : "Webhook changed"}</h1>
<dl><dt>Webhook ID</dt><dd>${escapeHtml(webhook.id)}</dd><dt>Name</dt><dd>${escapeHtml(webhook.name)}</dd><dt>Web address</dt><dd>${escapeHtml(webhook.url)}</dd><dt>Headers</dt><dd>${escapeHtml(headers)}</dd><dt>Signed</dt><dd>${webhook.signed ? "Yes, with your secret" : "No"}</dd><dt>Chats</dt><dd>${escapeHtml(chats)}</dd></dl>
<p class="muted">Each call is a POST with JSON and the headers webhook-id and webhook-timestamp. The same webhook-id can arrive twice, after a restart; handle it once.</p>
<p class="muted">This link no longer works. Your AI assistant can now list, test, pause and delete this webhook, and choose its chats.</p>`,
    { style: STYLE },
  );
}

export function deletedPage(name: string): string {
  return page(
    "Webhook deleted",
    `<h1>Webhook deleted</h1><p class="muted">${escapeHtml(name)} no longer receives messages, and its waiting deliveries were dropped.</p>`,
  );
}

export function notFoundPage(): string {
  return page(
    "Not found",
    `<h1>This webhook link is unknown</h1><p class="muted">It may have expired, been used, or the server restarted. Ask the AI client for a new link.</p>`,
  );
}

export function unavailablePage(): string {
  return page(
    "Webhooks are off",
    `<h1>Webhooks are off</h1><p class="muted">Set OWNER_PASSWORD on the server to add webhooks.</p>`,
  );
}

export function lockedPage(): string {
  return page(
    "Link locked",
    `<h1>This link is locked</h1><p class="muted">Too many wrong passwords were typed. Nothing was changed. Ask the AI client for a new link.</p>`,
  );
}
