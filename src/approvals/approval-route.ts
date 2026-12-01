import type { IncomingMessage, ServerResponse } from "node:http";
import { readSmallBody } from "../server/form.js";
import { PAGE_HEADERS } from "../server/html-page.js";
import { approvalForm, approvalResult, notFoundPage, unavailablePage } from "./approval-page.js";
import type { ApprovalStore } from "./approval-store.js";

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
export function createApprovalHandler(store: ApprovalStore): ApprovalHandler {
  return async (token, request, response) => {
    if (!store.isAvailable) {
      send(response, 503, unavailablePage());
      return;
    }
    const view = store.view(token);
    if (view === undefined) {
      send(response, 404, notFoundPage());
      return;
    }
    if (request.method === "GET" || request.method === "HEAD") {
      send(
        response,
        200,
        view.state === "waiting_for_owner" ? approvalForm(view) : approvalResult(view),
      );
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
      send(response, 413, approvalForm(view, "The form was too large."));
      return;
    }
    if (form.get("decision") === "decline") {
      store.decline(token);
    } else {
      const outcome = await store.approve(token, form.get("password") ?? "");
      if (outcome.kind === "locked") {
        const until = outcome.until.toISOString();
        send(
          response,
          429,
          approvalForm(
            view,
            `Too many wrong passwords. Passwords are accepted again at ${until}. Restarting the server ends the wait.`,
          ),
        );
        return;
      }
      if (outcome.kind === "wrong_password") {
        send(
          response,
          403,
          approvalForm(
            view,
            `Wrong password. ${outcome.attemptsLeft} attempts are left before this request locks.`,
          ),
        );
        return;
      }
    }
    const after = store.view(token);
    send(response, 200, after === undefined ? notFoundPage() : approvalResult(after));
  };
}
