import type { IncomingMessage, ServerResponse } from "node:http";
import type { AccountManager } from "../accounts/account-manager.js";
import type { OwnerPassword } from "../approvals/approval-store.js";
import type { Logger } from "../logging/logger.js";
import type { OwnerCheck, PinAction } from "../owner-check/owner-check.js";
import { confirmFields, typedCredential, wantsPin } from "../owner-check/owner-check-page.js";
import { readSmallBody } from "../server/form.js";
import { PAGE_HEADERS } from "../server/html-page.js";
import { EndpointError, parseEndpoint, resolveEndpoint } from "./endpoint.js";
import { HeaderProblem, parseHeaderLines, validSecret } from "./headers.js";
import type { SetupLinks, SetupTarget } from "./setup-links.js";
import {
  type ChatOption,
  deletedPage,
  type FormValues,
  lockedPage,
  notFoundPage,
  savedPage,
  setupForm,
  unavailablePage,
} from "./setup-page.js";
import { MAX_CHATS, type Webhook, type WebhookHeader, type WebhookStore } from "./webhook-store.js";

/** Room for a few hundred chosen chats. A larger body is refused unread. */
const MAX_FORM_BYTES = 128 * 1024;

/** A name is short, like the name of an account. */
const MAX_NAME_LENGTH = 60;

/** Webhooks of one account, so that the work for one message stays bounded. */
export const MAX_WEBHOOKS_PER_ACCOUNT = 20;

/** A person or a group. Statuses, broadcast lists and channels send no message to a webhook. */
const CHAT_ID = /^[\w.+-]{1,64}@(c\.us|g\.us|lid)$/;

export type SetupHandler = (
  token: string,
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<void>;

export interface SetupHandlerOptions {
  readonly links: SetupLinks;
  readonly store: WebhookStore;
  /** Without the owner password, nobody can add a webhook. */
  readonly password: OwnerPassword | undefined;
  readonly accounts: AccountManager;
  /** Confirms the owner with a PIN in WhatsApp, or the password without a reachable account. */
  readonly check: OwnerCheck;
  /** Tells the owner in WhatsApp about each change. */
  readonly onChange?: (change: WebhookChange) => void;
  /** Allows http and local endpoints, only in development. */
  readonly allowLocal: boolean;
  readonly logger: Logger;
}

/** A change that the owner confirmed, for the alert in WhatsApp. */
export interface WebhookChange {
  readonly kind: "added" | "changed" | "deleted";
  readonly webhook: Webhook;
  readonly accountName: string;
  /** The account that got the PIN, if the owner confirmed with one. */
  readonly pinAccountId: string | undefined;
}

/** The host of an address as typed, for the PIN message, also when it is not valid yet. */
function hostOf(value: string): string {
  try {
    return new URL(value.trim()).host || value.trim().slice(0, 80);
  } catch {
    return value.trim().slice(0, 80);
  }
}

/** What a PIN on this page confirms, from the form as the owner filled it in. */
function pinAction(
  webhook: Webhook | undefined,
  values: FormValues,
  accountName: string,
): PinAction {
  const typed = values.otherChats.split(/\r?\n/).filter((line) => line.trim() !== "").length;
  const chats = values.allChats ? "all" : `${values.selected.size + typed} chosen`;
  return {
    what:
      webhook === undefined ? "add a webhook" : `change or delete the webhook "${webhook.name}"`,
    account: accountName,
    details: `host ${hostOf(values.url)}, chats: ${chats}`,
  };
}

/** What the owner typed, checked and ready to store. */
interface Prepared {
  readonly name: string;
  readonly url: string;
  readonly allChats: boolean;
  readonly chats: Array<{ id: string; name: string | null }>;
  /** New headers, none, or undefined to keep the current ones. */
  readonly headers: WebhookHeader[] | undefined;
  readonly secret: string | null | undefined;
}

/** A problem with what the owner typed, shown on the form with the input kept. */
class FormProblem extends Error {
  override readonly name = "FormProblem";
}

function send(response: ServerResponse, status: number, html: string): void {
  response.writeHead(status, PAGE_HEADERS);
  response.end(html);
}

/** The chats to choose from, newest first, or undefined when the account is not connected. */
async function chatOptions(
  accounts: AccountManager,
  accountId: string,
): Promise<readonly ChatOption[] | undefined> {
  try {
    const chats = await accounts.port(accountId).listChats();
    return [...chats]
      .filter((chat) => CHAT_ID.test(chat.id))
      .sort((a, b) => (b.lastActivity ?? "").localeCompare(a.lastActivity ?? ""))
      .slice(0, MAX_CHATS)
      .map((chat) => ({ id: chat.id, name: chat.name || chat.id, isGroup: chat.isGroup }));
  } catch {
    return undefined;
  }
}

/** Adds chosen chats that the list does not show, so that the form never drops them. */
function withChosen(
  chats: readonly ChatOption[] | undefined,
  webhook: Webhook | undefined,
): readonly ChatOption[] | undefined {
  if (chats === undefined || webhook === undefined) {
    return chats;
  }
  const known = new Set(chats.map((chat) => chat.id));
  const missing = webhook.chats
    .filter((chat) => !known.has(chat.id))
    .map((chat) => ({
      id: chat.id,
      name: chat.name ?? chat.id,
      isGroup: chat.id.endsWith("@g.us"),
    }));
  return [...missing, ...chats];
}

function valuesOf(webhook: Webhook | undefined): FormValues {
  return {
    name: webhook?.name ?? "",
    url: webhook?.url ?? "",
    allChats: webhook?.allChats ?? false,
    selected: new Set(webhook?.chats.map((chat) => chat.id) ?? []),
    otherChats: "",
    headers: "",
  };
}

function valuesFromForm(form: URLSearchParams): FormValues {
  return {
    name: form.get("name") ?? "",
    url: form.get("url") ?? "",
    allChats: form.get("chats") === "all",
    selected: new Set(form.getAll("chat")),
    otherChats: form.get("other_chats") ?? "",
    // Kept on the form after a problem, so the owner need not type them again. The page is
    // private and never cached. The secret is never shown again.
    headers: form.get("headers") ?? "",
  };
}

/** The chosen chats with their names, or a problem to show. */
function chosenChats(
  values: FormValues,
  options: readonly ChatOption[] | undefined,
): Array<{ id: string; name: string | null }> {
  const typed = values.otherChats
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const ids = [...new Set([...values.selected, ...typed])];
  const invalid = ids.find((id) => !CHAT_ID.test(id));
  if (invalid !== undefined) {
    throw new FormProblem(
      `"${invalid.slice(0, 80)}" is not a chat ID. Use an ID such as 923001234567@c.us or 1203630@g.us.`,
    );
  }
  if (ids.length > MAX_CHATS) {
    throw new FormProblem(`Choose at most ${MAX_CHATS} chats, or choose all chats.`);
  }
  const names = new Map(options?.map((chat) => [chat.id, chat.name]) ?? []);
  return ids.map((id) => ({ id, name: names.get(id) ?? null }));
}

function validName(value: string): string {
  const name = value.trim().replace(/\s+/g, " ");
  if (name === "" || name.length > MAX_NAME_LENGTH) {
    throw new FormProblem(`The name must have 1 to ${MAX_NAME_LENGTH} characters.`);
  }
  return name;
}

/**
 * The headers to store: new ones, none when the owner removes them, or undefined to keep the
 * current ones of a webhook that is changed.
 */
function headersFrom(form: URLSearchParams, isNew: boolean): WebhookHeader[] | undefined {
  if (form.get("remove_headers") === "yes") {
    return [];
  }
  const text = form.get("headers") ?? "";
  if (text.trim() === "" && !isNew) {
    return undefined;
  }
  try {
    return parseHeaderLines(text);
  } catch (error) {
    throw error instanceof HeaderProblem ? new FormProblem(error.message) : error;
  }
}

/** The secret to store: a new one, null for none, or undefined to keep the current one. */
function secretFrom(form: URLSearchParams, isNew: boolean): string | null | undefined {
  if (form.get("remove_secret") === "yes") {
    return null;
  }
  const text = form.get("secret") ?? "";
  if (text.trim() === "") {
    return isNew ? null : undefined;
  }
  try {
    return validSecret(text);
  } catch (error) {
    throw error instanceof HeaderProblem ? new FormProblem(error.message) : error;
  }
}

/** Checks the address and that it leads to the public internet, before it is stored. */
async function validUrl(value: string, allowLocal: boolean): Promise<string> {
  try {
    const url = parseEndpoint(value, allowLocal);
    await resolveEndpoint(url, allowLocal);
    return url.href;
  } catch (error) {
    if (error instanceof EndpointError) {
      throw new FormProblem(error.message);
    }
    throw error;
  }
}

/**
 * Serves the page on which the owner adds, changes or deletes a webhook. Only the owner
 * password saves anything, so a client that has the link cannot point the account's messages
 * at an endpoint of its choice.
 */
export function createSetupHandler(options: SetupHandlerOptions): SetupHandler {
  const { links, store, password, accounts, check, allowLocal, logger } = options;
  const onChange = options.onChange ?? (() => undefined);
  const keyOf = (token: string) => `webhook:${token}`;

  const render = async (
    token: string,
    target: SetupTarget,
    webhook: Webhook | undefined,
    values: FormValues,
    message?: string,
  ): Promise<string> => {
    const account = accounts.list().find(({ id }) => id === target.accountId);
    return setupForm({
      confirm: confirmFields(check.mode(keyOf(token))),
      isNew: webhook === undefined,
      accountName: account?.name ?? target.accountId,
      expiresAt: target.expiresAt.toISOString(),
      values,
      chats: withChosen(await chatOptions(accounts, target.accountId), webhook),
      ...(webhook === undefined
        ? {}
        : { current: { headerNames: webhook.headerNames, signed: webhook.signed } }),
      ...(message === undefined ? {} : { message }),
    });
  };

  /** Checks everything the owner typed, before anything is confirmed or stored. */
  const prepare = async (
    target: SetupTarget,
    webhook: Webhook | undefined,
    values: FormValues,
    form: URLSearchParams,
  ): Promise<Prepared> => {
    const isNew = webhook === undefined;
    const chats = chosenChats(values, await chatOptions(accounts, target.accountId));
    const name = validName(values.name);
    const url = await validUrl(values.url, allowLocal);
    const headers = headersFrom(form, isNew);
    const secret = secretFrom(form, isNew);
    if (isNew && store.list(target.accountId).length >= MAX_WEBHOOKS_PER_ACCOUNT) {
      throw new FormProblem(
        `This account already has ${MAX_WEBHOOKS_PER_ACCOUNT} webhooks. Delete one first.`,
      );
    }
    return { name, url, allChats: values.allChats, chats, headers, secret };
  };

  const commit = (
    target: SetupTarget,
    webhook: Webhook | undefined,
    prepared: Prepared,
  ): Webhook | undefined => {
    const { name, url, allChats, chats, headers, secret } = prepared;
    if (webhook === undefined) {
      const created = store.create({
        accountId: target.accountId,
        name,
        url,
        allChats,
        chats,
        headers: headers ?? [],
        secret: secret ?? null,
      });
      logger.info("webhook.created", { webhookId: created.id, accountId: target.accountId });
      return created;
    }
    const updated = store.update(webhook.id, {
      name,
      url,
      allChats,
      chats,
      ...(headers === undefined ? {} : { headers }),
      ...(secret === undefined ? {} : { secret }),
    });
    if (updated !== undefined) {
      logger.info("webhook.updated", { webhookId: webhook.id });
    }
    return updated;
  };

  return async (token, request, response) => {
    if (password === undefined) {
      send(response, 503, unavailablePage());
      return;
    }
    const target = links.resolve(token);
    const account = target && accounts.list().find(({ id }) => id === target.accountId);
    const webhook = target?.webhookId === undefined ? undefined : store.get(target.webhookId);
    const isGone =
      target === undefined ||
      account === undefined ||
      (target.webhookId !== undefined && webhook?.accountId !== target.accountId);
    if (isGone) {
      // The link may have expired with a PIN still waiting.
      check.end(keyOf(token));
      send(response, 404, notFoundPage());
      return;
    }
    const key = keyOf(token);
    const show = async (status: number, values: FormValues, message?: string) =>
      send(response, status, await render(token, target, webhook, values, message));
    if (request.method === "GET" || request.method === "HEAD") {
      await show(200, valuesOf(webhook));
      return;
    }
    if (request.method !== "POST") {
      response.setHeader("allow", "GET, HEAD, POST");
      send(response, 405, notFoundPage());
      return;
    }
    const body = await readSmallBody(request, MAX_FORM_BYTES);
    if (body === undefined) {
      response.setHeader("connection", "close");
      await show(413, valuesOf(webhook), "The form was too large.");
      return;
    }
    const form = new URLSearchParams(body);
    const values = valuesFromForm(form);
    const isDelete = form.get("action") === "delete" && webhook !== undefined;
    const action = pinAction(webhook, values, account.name);
    let prepared: Prepared | undefined;
    if (!isDelete) {
      try {
        // Checked before a PIN is sent or used, so that the owner fixes the form first.
        prepared = await prepare(target, webhook, values, form);
      } catch (error) {
        if (!(error instanceof FormProblem)) {
          throw error;
        }
        await show(400, values, error.message);
        return;
      }
    }
    if (wantsPin(form)) {
      const sent = await check.sendPin(key, form.get("pin_account") ?? "", action);
      await show(
        sent.kind === "sent" ? 200 : 400,
        values,
        sent.kind === "sent"
          ? `A PIN is on its way to your own chat in ${sent.to.name}. Type it below.`
          : sent.message,
      );
      return;
    }
    // Deleting only takes access away, so a PIN of this link for a change also deletes.
    const result = check.confirm(
      key,
      typedCredential(form),
      isDelete ? undefined : action,
      password,
    );
    if (result.kind === "locked") {
      await show(
        429,
        values,
        `Too many wrong passwords. Passwords are accepted again at ${result.until.toISOString()}. Restarting the server ends the wait.`,
      );
      return;
    }
    if (result.kind === "problem") {
      await show(400, values, result.message);
      return;
    }
    if (result.kind === "wrong") {
      const left = links.countWrongPassword(token);
      if (left === 0) {
        check.end(key);
        send(response, 403, lockedPage());
        return;
      }
      await show(
        403,
        values,
        `Wrong ${result.credential}. ${left} attempts are left before this link stops working.`,
      );
      return;
    }
    links.revoke(token);
    check.end(key);
    const change = (kind: WebhookChange["kind"], changed: Webhook) =>
      onChange({
        kind,
        webhook: changed,
        accountName: account.name,
        pinAccountId: result.pinAccountId,
      });
    if (isDelete) {
      if (store.delete(webhook.id)) {
        logger.info("webhook.deleted", { webhookId: webhook.id });
        change("deleted", webhook);
      }
      send(response, 200, deletedPage(webhook.name));
      return;
    }
    if (prepared === undefined) {
      throw new Error("A change is always prepared.");
    }
    const saved = commit(target, webhook, prepared);
    if (saved === undefined) {
      send(response, 404, notFoundPage());
      return;
    }
    change(webhook === undefined ? "added" : "changed", saved);
    send(response, 200, savedPage(saved, webhook === undefined));
  };
}
