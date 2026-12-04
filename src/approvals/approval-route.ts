import type { IncomingMessage, ServerResponse } from "node:http";
import type { OwnerCheck, PinAction } from "../owner-check/owner-check.js";
import { confirmFields, typedCredential, wantsPin } from "../owner-check/owner-check-page.js";
import { readSmallBody } from "../server/form.js";
import { PAGE_HEADERS } from "../server/html-page.js";
import { approvalForm, approvalResult, notFoundPage, unavailablePage } from "./approval-page.js";
import type { ApprovalStore, ApprovalSummary, OwnerPassword } from "./approval-store.js";

/** What a PIN on this page approves: the title, the account and the first details. */
export function approvalAction(summary: ApprovalSummary): PinAction {
  const details = summary.details
    .slice(0, 2)
    .map(([label, value]) => `${label}: ${value.length > 80 ? `${value.slice(0, 79)}…` : value}`)
    .join("; ");
  return { what: `approve "${summary.title}"`, account: summary.account, details };
}

/** A form holds a password and a decision, so a larger body is refused unread. */
const MAX_FORM_BYTES = 4096;

export type ApprovalHandler = (
  token: string,
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<void>;

function send(response: ServerResponse, status: number, html: string): void {
  response.writeHead(status, PAGE_HEADERS);
  response.end(html);
}

/** Reads a small form, and rejects a body that is larger. */
async function readForm(request: IncomingMessage): Promise<URLSearchParams | undefined> {
  const body = await readSmallBody(request, MAX_FORM_BYTES);
  return body === undefined ? undefined : new URLSearchParams(body);
}

/** Serves the page on which the owner approves or declines one action. */
export function createApprovalHandler(
  store: ApprovalStore,
  check: OwnerCheck,
  password: OwnerPassword | undefined,
): ApprovalHandler {
  const keyOf = (token: string) => `approval:${token}`;
  return async (token, request, response) => {
    if (!store.isAvailable || password === undefined) {
      send(response, 503, unavailablePage());
      return;
    }
    const view = store.view(token);
    if (view === undefined) {
      check.end(keyOf(token));
      send(response, 404, notFoundPage());
      return;
    }
    const key = keyOf(token);
    const form_ = (status: number, message?: string) =>
      send(response, status, approvalForm(view, confirmFields(check.mode(key)), message));
    if (request.method === "GET" || request.method === "HEAD") {
      if (view.state === "waiting_for_owner") {
        form_(200);
      } else {
        check.end(key);
        send(response, 200, approvalResult(view));
      }
      return;
    }
    if (request.method !== "POST") {
      response.setHeader("allow", "GET, HEAD, POST");
      send(response, 405, notFoundPage());
      return;
    }
    const form = await readForm(request);
    if (form === undefined) {
      response.setHeader("connection", "close");
      form_(413, "The form was too large.");
      return;
    }
    if (wantsPin(form) && view.state === "waiting_for_owner") {
      const sent = await check.sendPin(
        key,
        form.get("pin_account") ?? "",
        approvalAction(view.summary),
      );
      form_(
        sent.kind === "sent" ? 200 : 400,
        sent.kind === "sent"
          ? `A PIN is on its way to your own chat in ${sent.to.name}. Type it below.`
          : sent.message,
      );
      return;
    }
    if (form.get("decision") === "decline") {
      store.decline(token);
    } else {
      const outcome = await store.approveVerified(token, () =>
        check.confirm(key, typedCredential(form), approvalAction(view.summary), password),
      );
      if (outcome.kind === "locked") {
        const until = outcome.until.toISOString();
        form_(
          429,
          `Too many wrong passwords. Passwords are accepted again at ${until}. Restarting the server ends the wait.`,
        );
        return;
      }
      if (outcome.kind === "problem") {
        form_(400, outcome.message);
        return;
      }
      if (outcome.kind === "wrong_password") {
        form_(
          403,
          `Wrong ${outcome.credential}. ${outcome.attemptsLeft} attempts are left before this request locks.`,
        );
        return;
      }
    }
    check.end(key);
    const after = store.view(token);
    send(response, 200, after === undefined ? notFoundPage() : approvalResult(after));
  };
}
