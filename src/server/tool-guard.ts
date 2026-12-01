import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { AccountError } from "../accounts/errors.js";
import type { Logger } from "../logging/logger.js";
import { type ClientAccess, mayUseAccount } from "../oauth/client-access.js";
import { accountId } from "../tools/schemas.js";
import { runTool } from "../tools/tool-result.js";

export type ToolKind = "own" | "manage" | "read" | "write";

/** Tools that concern only the client itself or show what it may use. */
const OWN = new Set(["wa_list_accounts", "wa_set_default_account"]);

/** Tools that decide which accounts and clients exist, or hold a sign-in. */
const MANAGE = new Set([
  "wa_add_account",
  "wa_rename_account",
  "wa_connect_account",
  "wa_disconnect_account",
  "wa_remove_account",
  "wa_get_sign_in_code",
  "wa_request_pairing_code",
  "wa_list_clients",
  "wa_revoke_client",
  // Webhooks send an account's messages out of the server, so only managing clients see them.
  "wa_get_webhook_setup_link",
  "wa_list_webhooks",
  "wa_list_webhook_deliveries",
  "wa_set_webhook_chats",
  "wa_test_webhook",
  "wa_set_webhook_enabled",
  "wa_delete_webhook",
]);

/** A result can hold what an approved send or removal returned, so it follows sending. */
const WRITE = new Set(["wa_get_approval"]);

/** A tool that is not known to only read counts as a change, so a forgotten one is refused. */
export function toolKind(name: string, isReadOnly: boolean): ToolKind {
  if (OWN.has(name)) {
    return "own";
  }
  if (MANAGE.has(name)) {
    return "manage";
  }
  return isReadOnly && !WRITE.has(name) ? "read" : "write";
}

export function mayUseTool(access: ClientAccess, kind: ToolKind): boolean {
  switch (kind) {
    case "manage":
      return access.manage;
    case "write":
      return access.level === "write";
    default:
      return true;
  }
}

interface ToolConfig {
  readonly annotations?: { readonly readOnlyHint?: boolean };
  readonly inputSchema?: unknown;
}

type Input = Record<string, unknown>;
type Callback = (input: Input, context: unknown) => unknown;
type Register = (name: string, config: ToolConfig, callback: Callback) => unknown;

/**
 * The server as one client sees it. This is the only place that decides what a client may use:
 * a tool it may not use does not exist for it, and every account that a call names is checked
 * before the tool runs, so that no tool can forget to.
 */
export function guardTools(server: McpServer, access: ClientAccess, logger: Logger): McpServer {
  const register = server.registerTool.bind(server) as unknown as Register;
  const guarded: Register = (name, config, callback) => {
    const kind = toolKind(name, config.annotations?.readOnlyHint === true);
    if (!mayUseTool(access, kind)) {
      return undefined;
    }
    const schema = config.inputSchema;
    if (!(schema instanceof z.ZodObject) || !("account_id" in schema.shape)) {
      return register(name, config, callback);
    }
    const inputSchema =
      kind === "read"
        ? schema.extend({
            account_id: accountId
              .optional()
              .describe(
                "ID of the account. Without it, the client's default account for reading is used",
              ),
          })
        : schema;
    return register(name, { ...config, inputSchema }, (input, context) => {
      const named = input["account_id"] ?? (kind === "read" ? access.defaultAccount : undefined);
      if (typeof named === "string" && mayUseAccount(access, named)) {
        return callback({ ...input, account_id: named }, context);
      }
      return runTool(name, logger, () => {
        throw new AccountError(
          typeof named === "string"
            ? "The owner did not allow this client to use this account. Call wa_list_accounts for those it may use."
            : "Name the account_id, or choose a default account with wa_set_default_account.",
        );
      });
    });
  };
  return new Proxy(server, {
    get(target, property) {
      if (property === "registerTool") {
        return guarded;
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
