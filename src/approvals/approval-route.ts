import type { IncomingMessage, ServerResponse } from "node:http";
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
  const declared = Number(request.headers["content-length"] ?? "0");
  if (declared > MAX_FORM_BYTES) {
    return undefined;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_FORM_BYTES) {
      return undefined;
    }
    chunks.push(chunk as Buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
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
