import { describe, expect, it } from "vitest";
import type { AccountSummary } from "../accounts/account-manager.js";
import { type ConsentView, consentPage } from "./consent-page.js";

const account = (id: string, name: string): AccountSummary => ({ id, name, status: "connected" });

const view = (accounts: readonly AccountSummary[], changes: Partial<ConsentView> = {}) =>
  consentPage({
    confirm: "<p>confirm</p>",
    requestId: "request",
    clientName: "ChatGPT",
    redirectHost: "chatgpt.com",
    accounts,
    wantsWrite: false,
    wantsManage: false,
    ...changes,
  });

describe("consent page (#120)", () => {
  it("asks for the accounts in one place, and never for a default account", () => {
    const html = view([account("acc_1", "Work"), account("acc_2", "Home")]);

    expect(html.match(/name="account"/g)).toHaveLength(3);
    expect(html).toContain("All of them, and accounts added later");
    expect(html).not.toMatch(/<select|default_account/);
    expect(html).not.toMatch(/ checked/);
  });

  it("chooses the only account already, without an option for all", () => {
    const html = view([account("acc_1", "Work")]);

    expect(html).toMatch(/value="acc_1" checked/);
    expect(html).not.toContain('value="all"');
  });

  it("says that no account is added yet, with nothing to choose", () => {
    const html = view([]);

    expect(html).not.toContain('name="account"');
    expect(html).toContain("No WhatsApp account is added yet");
  });

  it("makes the owner pick reading or sending, also when the app asks to send", () => {
    const html = view([account("acc_1", "Work")], { wantsWrite: true });

    expect(html).toMatch(/name="level" value="read" required/);
    expect(html).not.toMatch(/name="level"[^>]* checked/);
    expect(html).toContain("ChatGPT asks to send.");
  });

  it("keeps managing unchosen under More options, opened only when the app asks for it", () => {
    expect(view([])).toMatch(/<details><summary>More options<\/summary>/);
    const asked = view([], { wantsManage: true });

    expect(asked).toContain("<details open><summary>More options</summary>");
    expect(asked).not.toMatch(/name="manage"[^>]* checked/);
  });

  it("escapes the name that the app chose itself", () => {
    const html = view([], { clientName: "<b>Evil</b>" });

    expect(html).toContain("Let &lt;b&gt;Evil&lt;/b&gt; use your WhatsApp?");
    expect(html).not.toContain("<b>Evil</b>");
  });
});
