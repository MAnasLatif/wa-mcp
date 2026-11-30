import type { CallToolResult } from "@modelcontextprotocol/server";
import { toBuffer } from "qrcode";
import { z } from "zod";
import type { AccountManager, AccountProblem, SignInState } from "../accounts/account-manager.js";
import type { Logger } from "../logging/logger.js";
import type { ToolRegistration } from "../server/mcp-server.js";
import { jsonResult, runTool } from "./tool-result.js";

/** Shorter than the 60 seconds after which some clients give up on a tool. */
const SIGN_IN_WAIT_MS = 40_000;

const accountId = z.string().max(64).describe("ID of the account, as returned by wa_list_accounts");

const accountSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.enum(["disconnected", "starting", "waiting_for_sign_in", "signing_in", "connected"]),
  problem: z
    .enum(["signed_out", "sign_in_expired", "conflict", "connection_lost", "start_failed"])
    .optional(),
});

const PROBLEM_HELP: Readonly<Record<AccountProblem, string>> = {
  signed_out: "WhatsApp signed this account out. Connect it again and scan a new code.",
  sign_in_expired: "Nobody scanned the code in time. Connect the account again for a new code.",
  conflict: "WhatsApp Web was opened elsewhere with this session. Connect the account again.",
  connection_lost: "The connection was lost. Connect the account again.",
  start_failed: "WhatsApp Web could not be opened. Try to connect again.",
};

async function signInResult(state: SignInState): Promise<CallToolResult> {
  switch (state.kind) {
    case "code": {
      const image = await toBuffer(state.code, {
        type: "png",
        errorCorrectionLevel: "M",
        scale: 6,
      });
      return {
        content: [
          { type: "image", data: image.toString("base64"), mimeType: "image/png" },
          {
            type: "text",
            text:
              "Show this QR code to the owner. On the phone: WhatsApp, Linked devices, Link a device. " +
              "The code changes every 20 to 60 seconds, so call this tool again if it has expired.",
          },
        ],
      };
    }
    case "connected":
      return text("The account is connected. No code is needed.");
    case "pending":
      return text("The account is still connecting. Call this tool again.");
    case "disconnected":
      return text(
        state.problem === undefined
          ? "The account is disconnected. Connect it first, then ask for the code."
          : PROBLEM_HELP[state.problem],
      );
  }
}

function text(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }] };
}

export function registerAccountTools(manager: AccountManager, logger: Logger): ToolRegistration {
  return (server) => {
    server.registerTool(
      "wa_list_accounts",
      {
        title: "List WhatsApp accounts",
        description:
          "Lists the owner's WhatsApp accounts with ID, name and status. Call this first to find the ID of an account.",
        inputSchema: z.strictObject({}),
        outputSchema: z.object({ accounts: z.array(accountSchema) }),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      () =>
        runTool("wa_list_accounts", logger, () => jsonResult({ accounts: [...manager.list()] })),
    );

    server.registerTool(
      "wa_add_account",
      {
        title: "Add a WhatsApp account",
        description:
          'Adds an account, for example "Personal" or "Company". It stays disconnected until wa_connect_account is called.',
        inputSchema: z.strictObject({
          name: z.string().max(200).describe("Name that the owner uses for this account"),
        }),
        outputSchema: accountSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      ({ name }) => runTool("wa_add_account", logger, () => jsonResult({ ...manager.add(name) })),
    );

    server.registerTool(
      "wa_connect_account",
      {
        title: "Connect a WhatsApp account",
        description:
          "Starts connecting an account, or connects it again. Then call wa_get_sign_in_code, which returns a QR code if signing in is needed.",
        inputSchema: z.strictObject({ account_id: accountId }),
        outputSchema: accountSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
      },
      ({ account_id }) =>
        runTool("wa_connect_account", logger, async () =>
          jsonResult({ ...(await manager.connect(account_id)) }),
        ),
    );

    server.registerTool(
      "wa_get_sign_in_code",
      {
        title: "Get the WhatsApp sign-in code",
        description:
          "Returns the QR code of an account that is connecting, as an image, or says that the account is already connected. May wait up to 40 seconds.",
        inputSchema: z.strictObject({ account_id: accountId }),
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      ({ account_id }, context) =>
        runTool("wa_get_sign_in_code", logger, async () =>
          signInResult(
            await manager.waitForSignIn(account_id, SIGN_IN_WAIT_MS, context.mcpReq.signal),
          ),
        ),
    );

    server.registerTool(
      "wa_disconnect_account",
      {
        title: "Disconnect a WhatsApp account",
        description:
          "Disconnects an account and keeps its sign-in, so that it can connect again without a new code.",
        inputSchema: z.strictObject({ account_id: accountId }),
        outputSchema: accountSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
      },
      ({ account_id }) =>
        runTool("wa_disconnect_account", logger, async () =>
          jsonResult({ ...(await manager.disconnect(account_id)) }),
        ),
    );
  };
}
