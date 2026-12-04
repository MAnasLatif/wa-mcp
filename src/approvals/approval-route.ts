import type { IncomingMessage, ServerResponse } from "node:http";
import type { OwnerCheck } from "../owner-check/owner-check.js";
import {
  gatePage,
  sessionCookie,
  sessionOf,
  typedPin,
  wantsPin,
} from "../owner-check/owner-check-page.js";
import { readSmallBody } from "../server/form.js";
import { PAGE_HEADERS } from "../server/html-page.js";
import { approvalForm, approvalResult, notFoundPage } from "./approval-page.js";
import type { ApprovalStore } from "./approval-store.js";

/** A form holds a PIN and a decision, so a larger body is refused unread. */
const MAX_FORM_BYTES = 4096;

export type ApprovalHandler = (
  token: string,
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<void>;

function send(
  response: ServerResponse,
  status: number,
  html: string,
  headers: Readonly<Record<string, string>> = {},
): void {
  response.writeHead(status, { ...PAGE_HEADERS, ...headers });
  response.end(html);
}

/**
 * Serves the page on which the owner approves or declines one action. The link alone shows only
 * the PIN step; the action and its details appear for the browser that typed the PIN from the
 * owner's WhatsApp, which then approves with one press.
 */
export function createApprovalHandler(store: ApprovalStore, check: OwnerCheck): ApprovalHandler {
  const keyOf = (token: string) => `approval:${token}`;
  return async (token, request, response) => {
    const view = store.view(token);
    if (view === undefined) {
      check.end(keyOf(token));
      send(response, 404, notFoundPage());
      return;
    }
    const key = keyOf(token);
    const verified = check.verified(key, sessionOf(request, key));
    const gate = (status: number, message?: string) =>
      send(
        response,
        status,
        gatePage({
          title: "Approve a WhatsApp action",
          intro: "Your AI assistant asked for an action that needs your approval.",
          mode: check.mode(key),
          cancel: { name: "decision", value: "decline", label: "Decline" },
          ...(message === undefined ? {} : { message }),
        }),
      );
    const finished = () => {
      check.end(key);
      const after = store.view(token);
      send(response, 200, after === undefined ? notFoundPage() : approvalResult(after));
    };
    if (view.state !== "waiting_for_owner") {
      // The result tells nothing more than the state that the client already gets.
      finished();
      return;
    }
    if (request.method === "GET" || request.method === "HEAD") {
      if (verified === undefined) {
        gate(200);
      } else {
        send(response, 200, approvalForm(view));
      }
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
      gate(413, "The form was too large.");
      return;
    }
    const form = new URLSearchParams(body);
    // Declining only stops the action, so it needs no PIN.
    if (form.get("decision") === "decline") {
      store.decline(token);
      finished();
      return;
    }
    if (verified !== undefined) {
      if (form.get("decision") === "approve") {
        await store.approve(token);
        finished();
      } else {
        send(response, 400, approvalForm(view, "Choose Approve or Decline."));
      }
      return;
    }
    if (wantsPin(form)) {
      const sent = await check.sendPin(key, form.get("pin_account") ?? "", {
        what: `the approval "${view.summary.title}"`,
        account: view.summary.account,
      });
      gate(sent.kind === "sent" ? 200 : 400, sent.kind === "sent" ? undefined : sent.message);
      return;
    }
    const pin = typedPin(form);
    if (pin === undefined) {
      gate(403, "Confirm with a PIN from your WhatsApp first.");
      return;
    }
    const result = check.confirm(key, pin);
    if (result.kind === "problem") {
      gate(400, result.message);
      return;
    }
    if (result.kind === "wrong") {
      const left = store.countWrongPin(token);
      if (left === 0) {
        finished();
        return;
      }
      gate(403, `Wrong PIN. ${left} attempts are left before this request locks.`);
      return;
    }
    send(response, 200, approvalForm(view), {
      "set-cookie": sessionCookie(key, result.session, `/approve/${token}`),
    });
  };
}
