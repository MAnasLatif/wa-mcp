import { CONFIRM_STYLE } from "../owner-check/owner-check-page.js";
import { avatar, escapeHtml, page } from "../server/html-page.js";
import type { Webhook } from "./webhook-store.js";

/** Rules for the parts that only this page has. The rest is the shared look. */
const STYLE = `
.chats{max-height:360px;overflow:auto;margin-top:4px}
.chats h3{font-size:.8rem;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin:14px 0 2px}
textarea{min-height:80px}
${CONFIRM_STYLE}`;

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
  /** The confirm step: a PIN from WhatsApp, or the owner password. */
  readonly confirm: string;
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
  return message === undefined
    ? ""
    : `<div class="notice" role="alert">${escapeHtml(message)}</div>`;
}

/** A step of the form, numbered as the owner fills it in. */
function step(number: number, title: string): string {
  return `<h2><b>${number}</b>${title}</h2>`;
}

/** A chat as a row of WhatsApp's chat list, with its checkbox at the end. */
function chatRow(chat: ChatOption, selected: ReadonlySet<string>): string {
  const checked = selected.has(chat.id) ? " checked" : "";
  return `<label class="choice">${avatar(chat.name)}<span>${escapeHtml(chat.name)}<small>${chat.isGroup ? "Group" : "Contact"}</small></span><input type="checkbox" name="chat" value="${escapeHtml(chat.id)}"${checked}></label>`;
}

function chatList(view: FormView): string {
  if (view.chats === undefined) {
    return `<p class="hint">The account is not connected, so its chats cannot be listed. You can choose chats later by asking your AI assistant.</p>`;
  }
  const groups = view.chats.filter((chat) => chat.isGroup);
  const people = view.chats.filter((chat) => !chat.isGroup);
  const section = (title: string, chats: readonly ChatOption[]) =>
    chats.length === 0
      ? ""
      : `<h3>${title}</h3>${chats.map((chat) => chatRow(chat, view.values.selected)).join("")}`;
  return `<div class="chats">${section("Groups", groups)}${section("Contacts", people)}</div>`;
}

function currentAuth(view: FormView): string {
  if (view.current === undefined) {
    return "";
  }
  const names =
    view.current.headerNames.length === 0 ? "none" : view.current.headerNames.join(", ");
  return `<p class="hint">Now: headers ${escapeHtml(names)}; ${view.current.signed ? "signed with your secret" : "not signed"}. Leave the fields empty to keep them.</p>
<label class="choice"><span>Remove all headers</span><input type="checkbox" name="remove_headers" value="yes"></label>
<label class="choice"><span>Stop signing</span><input type="checkbox" name="remove_secret" value="yes"></label>`;
}

/** How long the link still works, in whole minutes. */
function minutesLeft(expiresAt: string): number {
  return Math.max(1, Math.ceil((Date.parse(expiresAt) - Date.now()) / 60_000));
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
<p class="muted">For your account <strong>${escapeHtml(view.accountName)}</strong>. New messages from the chats you choose go to your own system.</p>
${notice(view.message)}
<form method="post">
${step(1, "Name")}
<input id="name" name="name" maxlength="60" required aria-label="Name" placeholder="For example: Orders" value="${escapeHtml(values.name)}">
${step(2, "Your web address")}
<input id="url" name="url" type="url" maxlength="2048" required aria-label="Web address" placeholder="https://example.com/whatsapp" value="${escapeHtml(values.url)}">
<p class="hint">Your system receives each new message here. It starts with https://.</p>
${step(3, "Which chats?")}
<label class="choice"><input type="radio" name="chats" value="selected"${someChecked}><span>Only the chats I choose<small>Choose below, or later by asking your AI assistant</small></span></label>
<label class="choice"><input type="radio" name="chats" value="all"${allChecked}><span>All chats<small>Every new message of this account</small></span></label>
${chatList(view)}
<details${values.headers === "" && values.otherChats === "" ? "" : " open"}><summary>More options</summary>
<label for="headers">Headers your system expects</label>
<textarea id="headers" name="headers" placeholder="Authorization: Bearer your-token">${escapeHtml(values.headers)}</textarea>
<p class="hint">One per line, as Name: value. Every call carries them.</p>
<label for="secret">Signing secret</label>
<input id="secret" name="secret" type="password" autocomplete="off" maxlength="256">
<p class="hint">Optional. Every call is then signed with it, as Standard Webhooks describes.</p>
${currentAuth(view)}
<label for="other_chats">Add chats by ID</label>
<textarea id="other_chats" name="other_chats" placeholder="923001234567@c.us">${escapeHtml(values.otherChats)}</textarea>
<p class="hint">One per line, such as 923001234567@c.us for a person or 1203630@g.us for a group.</p>
</details>
${step(4, "Confirm")}
${view.confirm}
<div class="actions">
<button class="approve" type="submit" name="action" value="save">Save webhook</button>
${remove}
</div>
</form>
<p class="muted" style="margin:16px 0 0">This page works once, for <time datetime="${escapeHtml(view.expiresAt)}">${minutesLeft(view.expiresAt)} more minutes</time>.</p>`,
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
  const title = isNew ? "Webhook added" : "Webhook changed";
  return page(
    title,
    `<h1>${title}</h1>
<div class="success" role="status"><strong>Saved.</strong> ${escapeHtml(webhook.name)} is ready.</div>
<dl><dt>Web address</dt><dd>${escapeHtml(webhook.url)}</dd><dt>Chats</dt><dd>${escapeHtml(chats)}</dd><dt>Headers</dt><dd>${escapeHtml(headers)}</dd><dt>Signed</dt><dd>${webhook.signed ? "Yes, with your secret" : "No"}</dd><dt>Webhook ID</dt><dd>${escapeHtml(webhook.id)}</dd></dl>
<p class="muted">You can close this page. Your AI assistant can now choose chats, test, pause and delete this webhook.</p>
<details><summary>For your developer</summary><p class="hint">Each call is a POST with JSON and the headers webhook-id and webhook-timestamp, plus webhook-signature with a secret. The same webhook-id can arrive twice after a restart; handle it once.</p></details>`,
    { style: STYLE },
  );
}

export function deletedPage(name: string): string {
  return page(
    "Webhook deleted",
    `<h1>Webhook deleted</h1><div class="success" role="status">${escapeHtml(name)} no longer receives messages.</div><p class="muted">You can close this page.</p>`,
  );
}

export function notFoundPage(): string {
  return page(
    "Not found",
    `<h1>This webhook link no longer works</h1><p class="muted">It may have expired, been used, or the server restarted. Ask your AI assistant for a new link.</p>`,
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
    `<h1>This link is locked</h1><p class="muted">Too many wrong PINs or passwords were typed. Nothing was changed. Ask your AI assistant for a new link.</p>`,
  );
}
