import { z } from "zod";
import type { AccountManager } from "../accounts/account-manager.js";
import { AccountError } from "../accounts/errors.js";
import type { Logger } from "../logging/logger.js";
import { mayUseAccount } from "../oauth/client-access.js";
import type { OAuthStore } from "../oauth/oauth-store.js";
import type { ToolRegistration } from "../server/mcp-server.js";
import { accountId } from "./schemas.js";
import { jsonResult, runTool } from "./tool-result.js";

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
          "Lists the clients that the owner connected with OAuth, and what each may do. Clients choose their own names.",
        inputSchema: z.strictObject({}),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      () =>
        runTool("wa_list_clients", logger, () =>
          jsonResult({
            clients: store.approvedClients().map(({ id, name, grant, approvedAt }) => ({
              client_id: id,
              name,
              approved_at: new Date(approvedAt).toISOString(),
              accounts: grant.accounts === "all" ? "all" : [...grant.accounts],
              may_send_and_change: grant.level === "write",
              may_manage: grant.manage,
              default_account_id: grant.defaultAccount,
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
