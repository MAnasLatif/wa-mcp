import type { CallToolResult } from "@modelcontextprotocol/server";
import type {
  ApprovalResult,
  ApprovalStore,
  ApprovalSummary,
} from "../approvals/approval-store.js";
import { HUMAN_ONLY, OWNER_LINK_RULE } from "../server/owner-links.js";
import { jsonResult } from "./tool-result.js";

const APPROVAL_HELP =
  `${OWNER_LINK_RULE} Give the owner the approval_url. The page opens only with a PIN sent to the owner's own WhatsApp chat, which no client can read, and then the owner approves; ` +
  "the action then runs once, exactly as shown. Call wa_get_approval with the approval_id to see the result.";

/** Tools that only ask: the owner decides on a page that no client can use alone. */
export const ASKS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

export type Ask = (summary: ApprovalSummary, run: () => Promise<ApprovalResult>) => CallToolResult;

/** Stores an action for the owner's approval and returns the link for the owner. */
export function createAsk(store: ApprovalStore, publicUrl: URL): Ask {
  return (summary, run) => {
    const { id, token, expiresAt } = store.create(summary, run);
    return jsonResult({
      status: "waiting_for_owner",
      approval_id: id,
      approval_url: new URL(`/approve/${token}`, publicUrl).href,
      ...HUMAN_ONLY,
      expires_at: expiresAt.toISOString(),
      next_step: APPROVAL_HELP,
    });
  };
}
