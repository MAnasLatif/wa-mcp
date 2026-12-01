import { z } from "zod";
import type { AccountManager } from "../accounts/account-manager.js";
import { AccountError } from "../accounts/errors.js";
import type { Logger } from "../logging/logger.js";
import { mayUseAccount } from "../oauth/client-access.js";
import type { OAuthStore } from "../oauth/oauth-store.js";
import type { ToolRegistration } from "../server/mcp-server.js";
import { accountId } from "./schemas.js";
import { jsonResult, runTool } from "./tool-result.js";

/** Where a client returns after sign-in, which tells apart clients of the same name. */
function returnHost(redirectUris: readonly string[]): string | null {
  const first = redirectUris[0];
  return first !== undefined && URL.canParse(first) ? new URL(first).host : null;
}

/** The client's own default account, and the clients that the owner connected. */
export function registerClientTools(
  manager: AccountManager,
  store: OAuthStore,
  logger: Logger,
): ToolRegistration {
  return (server, access) => {
    server.registerTool(
      "wa_set_default_account",
      {
        title: "Choose the default account for reading",
        description:
          "Chooses the account that this client's reading tools use when they name none, or none with null. It is never used for sending or changing, and does not affect other clients.",
        inputSchema: z.strictObject({ default_account_id: accountId.nullable() }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      (input) =>
        runTool("wa_set_default_account", logger, () => {
          const id = input.default_account_id;
          const exists = manager.list().some((account) => account.id === id);
          if (id !== null && !(exists && mayUseAccount(access, id))) {
            throw new AccountError(
              "This client may not use that account. Call wa_list_accounts for those it may use.",
            );
          }
          store.setDefaultAccount(access.clientId, id);
          return jsonResult({ status: "set", default_account_id: id });
        }),
    );

    server.registerTool(
      "wa_list_clients",
      {
        title: "List connected clients",
        description:
          "Lists the clients that the owner connected with OAuth, newest first, with what each may do, when it was approved, when it last renewed its sign-in, and where it returns after sign-in. Clients choose their own names, and logging out in a client may leave its permission here: several entries with one name are separate permissions. Keep the one the owner uses, usually the newest or the one renewed last, and end the others with wa_revoke_client.",
        inputSchema: z.strictObject({}),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      () =>
        runTool("wa_list_clients", logger, () =>
          jsonResult({
            clients: store.approvedClients().map((client) => ({
              client_id: client.id,
              name: client.name,
              returns_to: returnHost(client.redirectUris),
              approved_at: new Date(client.approvedAt).toISOString(),
              last_renewed_at: new Date(client.lastRenewedAt).toISOString(),
              ends_if_unused_at: new Date(client.endsIfUnusedAt).toISOString(),
              accounts: client.grant.accounts === "all" ? "all" : [...client.grant.accounts],
              may_send_and_change: client.grant.level === "write",
              may_manage: client.grant.manage,
              default_account_id: client.grant.defaultAccount,
            })),
          }),
        ),
    );

    server.registerTool(
      "wa_revoke_client",
      {
        title: "Disconnect a client",
        description:
          "Takes every permission and token from a connected client at once. It must ask the owner again to connect.",
        inputSchema: z.strictObject({
          client_id: z
            .string()
            .regex(/^client_[0-9a-f]{32}$/, "Use a client ID as returned by wa_list_clients"),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      (input) =>
        runTool("wa_revoke_client", logger, () => {
          if (!store.revoke(input.client_id)) {
            throw new AccountError("No connected client has this ID. Call wa_list_clients.");
          }
          logger.info("oauth.client_revoked", { clientId: input.client_id });
          return jsonResult({ status: "revoked" });
        }),
    );
  };
}
