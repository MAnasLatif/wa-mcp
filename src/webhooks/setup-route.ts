import type { IncomingMessage, ServerResponse } from "node:http";
import type { AccountManager } from "../accounts/account-manager.js";
import type { OwnerPassword } from "../approvals/approval-store.js";
import type { Logger } from "../logging/logger.js";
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
  /** Allows http and local endpoints, only in development. */
  readonly allowLocal: boolean;
  readonly logger: Logger;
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
  const { links, store, password, accounts, allowLocal, logger } = options;

  const render = async (
    target: SetupTarget,
    webhook: Webhook | undefined,
    values: FormValues,
    message?: string,
  ): Promise<string> => {
    const account = accounts.list().find(({ id }) => id === target.accountId);
    return setupForm({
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

  const save = async (
    target: SetupTarget,
    webhook: Webhook | undefined,
    values: FormValues,
    form: URLSearchParams,
  ): Promise<string> => {
    const isNew = webhook === undefined;
    const chats = chosenChats(values, await chatOptions(accounts, target.accountId));
    const name = validName(values.name);
    const url = await validUrl(values.url, allowLocal);
    const headers = headersFrom(form, isNew);
    const secret = secretFrom(form, isNew);
    if (webhook === undefined) {
      if (store.list(target.accountId).length >= MAX_WEBHOOKS_PER_ACCOUNT) {
        throw new FormProblem(
          `This account already has ${MAX_WEBHOOKS_PER_ACCOUNT} webhooks. Delete one first.`,
        );
      }
      const created = store.create({
        accountId: target.accountId,
        name,
        url,
        allChats: values.allChats,
        chats,
        headers: headers ?? [],
        secret: secret ?? null,
      });
      logger.info("webhook.created", { webhookId: created.id, accountId: target.accountId });
      return savedPage(created, true);
    }
    const updated = store.update(webhook.id, {
      name,
      url,
      allChats: values.allChats,
      chats,
      ...(headers === undefined ? {} : { headers }),
      ...(secret === undefined ? {} : { secret }),
    });
    if (updated === undefined) {
      return notFoundPage();
    }
    logger.info("webhook.updated", { webhookId: webhook.id });
    return savedPage(updated, false);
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
      send(response, 404, notFoundPage());
      return;
    }
    if (request.method === "GET" || request.method === "HEAD") {
      send(response, 200, await render(target, webhook, valuesOf(webhook)));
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
      send(
        response,
        413,
        await render(target, webhook, valuesOf(webhook), "The form was too large."),
      );
      return;
    }
    const form = new URLSearchParams(body);
    const values = valuesFromForm(form);
    const check = password.check(form.get("password") ?? "");
    if (check === "locked") {
      const until = password.lockedUntil?.toISOString() ?? "later";
      send(
        response,
        429,
        await render(
          target,
          webhook,
          values,
          `Too many wrong passwords. Passwords are accepted again at ${until}. Restarting the server ends the wait.`,
        ),
      );
      return;
    }
    if (check === "wrong") {
      const left = links.countWrongPassword(token);
      send(
        response,
        403,
        left === 0
          ? lockedPage()
          : await render(
              target,
              webhook,
              values,
              `Wrong password. ${left} attempts are left before this link stops working.`,
            ),
      );
      return;
    }
    if (form.get("action") === "delete" && webhook !== undefined) {
      if (store.delete(webhook.id)) {
        logger.info("webhook.deleted", { webhookId: webhook.id });
      }
      links.revoke(token);
      send(response, 200, deletedPage(webhook.name));
      return;
    }
    try {
      const html = await save(target, webhook, values, form);
      links.revoke(token);
      send(response, 200, html);
    } catch (error) {
      if (!(error instanceof FormProblem)) {
        throw error;
      }
      send(response, 400, await render(target, webhook, values, error.message));
    }
  };
}
