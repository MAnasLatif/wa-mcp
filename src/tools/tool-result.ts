import type { CallToolResult } from "@modelcontextprotocol/server";
import { AccountError } from "../accounts/account-manager.js";
import type { Logger } from "../logging/logger.js";

/** Clients that do not read structured content get the same data as text. */
export function jsonResult(data: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}

/** Shows only errors that were written for the caller, and hides every other detail. */
export async function runTool(
  tool: string,
  logger: Logger,
  action: () => Promise<CallToolResult> | CallToolResult,
): Promise<CallToolResult> {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof AccountError)) {
      logger.error("tool.failed", { tool });
    }
    const text =
      error instanceof AccountError
        ? error.message
        : "The action failed. List the accounts to see their state, then try again.";
    return { content: [{ type: "text", text }], isError: true };
  }
}
