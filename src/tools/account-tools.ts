import type { CallToolResult } from "@modelcontextprotocol/server";
import { toBuffer } from "qrcode";
import { z } from "zod";
import type { AccountManager, AccountProblem, SignInState } from "../accounts/account-manager.js";
import type { Logger } from "../logging/logger.js";
import { mayUseAccount } from "../oauth/client-access.js";
import type { ToolRegistration } from "../server/mcp-server.js";
import type { SignInLinks } from "../sign-in/sign-in-links.js";
import { formatPairingCode } from "../sign-in/sign-in-page.js";
import { accountId, phoneNumber } from "./schemas.js";
import { jsonResult, runTool } from "./tool-result.js";

/** Shorter than the 60 seconds after which some clients give up on a tool. */
const SIGN_IN_WAIT_MS = 40_000;

/** WhatsApp replaces its first code after 60 seconds and every later one after 20. */
const CODE_LIFETIME_MS = 60_000;

const accountSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.enum(["disconnected", "starting", "waiting_for_sign_in", "signing_in", "connected"]),
  problem: z
    .enum(["signed_out", "sign_in_expired", "conflict", "connection_lost", "start_failed"])
    .optional(),
  nextRetryAt: z.string().optional(),
});

const PROBLEM_HELP: Readonly<Record<AccountProblem, string>> = {
  signed_out: "WhatsApp signed this account out. Connect it again and scan a new code.",
  sign_in_expired: "Nobody scanned the code in time. Connect the account again for a new code.",
  conflict: "WhatsApp Web was opened elsewhere with this session. Connect the account again.",
  connection_lost:
    "The connection was lost. The server tries again by itself; wa_list_accounts shows when. Connect the account to try at once.",
  start_failed:
    "WhatsApp Web could not be opened. The server tries again by itself; wa_list_accounts shows when.",
};

/** A link to the sign-in page, for clients that show no images and phones that cannot scan. */
type PageLink = () => { readonly url: string; readonly expiresAt: Date };

function pageText(link: PageLink): string {
  const { url, expiresAt } = link();
  return (
    `The owner can also open this sign-in page in any browser. It shows the current code and the result, and works until ${expiresAt.toISOString()} or the sign-in: ${url} ` +
    "If the owner's only screen is the phone of the account, call wa_request_pairing_code instead."
  );
}

async function signInResult(state: SignInState, link: PageLink): Promise<CallToolResult> {
  switch (state.kind) {
    case "code": {
      if (state.pairingCode !== undefined) {
        return text(
          `Pairing code: ${formatPairingCode(state.pairingCode)}. Show it to the owner. On the phone: WhatsApp, Linked devices, Link a device, Link with phone number instead, then type the code. WhatsApp replaces it about every three minutes; call this tool again for the current one. ${pageText(link)}`,
        );
      }
      const image = await toBuffer(state.code, {
        type: "png",
        errorCorrectionLevel: "M",
        scale: 6,
      });
      return {
        content: [
          { type: "image", data: image.toString("base64"), mimeType: "image/png" },
          { type: "text", text: codeHelp(state.ageMs) },
          { type: "text", text: pageText(link) },
        ],
      };
    }
    case "connected":
      return text("The account is connected. No code is needed.");
    case "pending":
      return text(`The account is still connecting. Call this tool again. ${pageText(link)}`);
    case "disconnected":
      return text(
        state.problem === undefined
          ? "The account is disconnected. Connect it first, then ask for the code."
          : PROBLEM_HELP[state.problem],
      );
  }
}

function codeHelp(ageMs: number): string {
  const seconds = Math.floor(ageMs / 1000);
  const age =
    ageMs < CODE_LIFETIME_MS
      ? `This code arrived ${seconds} seconds ago. WhatsApp replaces it after 20 to 60 seconds, so call this tool again if it is rejected.`
      : `No new code has arrived for ${seconds} seconds, so WhatsApp may have replaced this one. ` +
        "This happens when the server is short of processor or memory. If the phone rejects it, " +
        "call wa_disconnect_account and then wa_connect_account for a new code.";
  return (
    "Show this QR code to the owner now. On the phone: WhatsApp, Linked devices, Link a device. " +
    `${age} After the scan, signing in can take a few minutes on a small server: ` +
    "call wa_list_accounts until the account is connected."
  );
}

function text(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }] };
}

export function registerAccountTools(
  manager: AccountManager,
  signInLinks: SignInLinks,
  publicUrl: URL,
  logger: Logger,
): ToolRegistration {
  const pageLink =
    (account: string): PageLink =>
    () => {
      const { token, expiresAt } = signInLinks.linkFor(account);
      return { url: new URL(`/sign-in/${token}`, publicUrl).href, expiresAt };
    };

  return (server, access) => {
    server.registerTool(
      "wa_list_accounts",
      {
        title: "List WhatsApp accounts",
        description:
          "Lists the owner's WhatsApp accounts with ID, name and status. Call this first to find the ID of an account.",
        inputSchema: z.strictObject({}),
        outputSchema: z.object({
          accounts: z.array(accountSchema),
          default_account_id: z.string().nullable(),
        }),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      () =>
        runTool("wa_list_accounts", logger, () =>
          jsonResult({
            accounts: manager.list().filter(({ id }) => mayUseAccount(access, id)),
            default_account_id: access.defaultAccount,
          }),
        ),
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
      "wa_rename_account",
      {
        title: "Rename a WhatsApp account",
        description: "Changes the name that the owner uses for an account.",
        inputSchema: z.strictObject({
          account_id: accountId,
          name: z.string().max(200).describe("The new name"),
        }),
        outputSchema: accountSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      ({ account_id, name }) =>
        runTool("wa_rename_account", logger, () =>
          jsonResult({ ...manager.rename(account_id, name) }),
        ),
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
          "Returns the QR code of an account that is connecting, as an image, with a link to a sign-in page that shows it too, or says that the account is already connected. May wait up to 40 seconds.",
        inputSchema: z.strictObject({ account_id: accountId }),
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      ({ account_id }, context) =>
        runTool("wa_get_sign_in_code", logger, async () =>
          signInResult(
            await manager.waitForSignIn(account_id, SIGN_IN_WAIT_MS, context.mcpReq.signal),
            pageLink(account_id),
          ),
        ),
    );

    server.registerTool(
      "wa_request_pairing_code",
      {
        title: "Get a WhatsApp pairing code",
        description:
          "Returns an 8-character code that the owner types on the phone of the account, instead of scanning the QR code. Use it when the owner's only screen is that phone. The account must be waiting for sign-in: call wa_get_sign_in_code first. WhatsApp also shows a notification on the phone.",
        inputSchema: z.strictObject({
          account_id: accountId,
          phone_number: phoneNumber.describe(
            "The phone number of the WhatsApp account to link, with country code",
          ),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      (input) =>
        runTool("wa_request_pairing_code", logger, async () => {
          const code = await manager.requestPairingCode(input.account_id, input.phone_number);
          return text(
            `Pairing code: ${formatPairingCode(code)}. Show it to the owner. On the phone: WhatsApp, Linked devices, Link a device, Link with phone number instead, then type the code. WhatsApp replaces it about every three minutes; wa_get_sign_in_code returns the current one. ${pageText(pageLink(input.account_id))}`,
          );
        }),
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
