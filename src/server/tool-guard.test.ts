import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { staticAccess } from "../oauth/client-access.js";
import { type Harness, startHarness } from "../testing/tool-harness.js";
import { mayUseTool, toolKind } from "./tool-guard.js";

const READER = { ...staticAccess(null), level: "read", manage: false } as const;

/** Every tool that a client with reading alone may use. A new tool must be added on purpose. */
const READING_TOOLS = [
  "wa_find_number",
  "wa_get_channel_by_invite",
  "wa_get_chat",
  "wa_get_common_groups",
  "wa_get_contact",
  "wa_get_customer_note",
  "wa_get_group_invite",
  "wa_get_invite_info",
  "wa_get_media",
  "wa_get_membership_requests",
  "wa_get_message_details",
  "wa_get_pinned_messages",
  "wa_get_profile_picture",
  "wa_list_accounts",
  "wa_list_approved_contacts",
  "wa_list_blocked_contacts",
  "wa_list_channels",
  "wa_list_chats",
  "wa_list_contacts",
  "wa_list_labels",
  "wa_list_status_updates",
  "wa_read_messages",
  "wa_search_messages",
  "wa_set_default_account",
];

describe("tool guard", () => {
  let harness: Harness;
  let tools: Awaited<ReturnType<Harness["tools"]>>;

  beforeAll(async () => {
    harness = await startHarness();
    tools = await harness.tools();
  });

  afterAll(async () => {
    await harness.stop();
  });

  it("gives reading exactly the listed tools", () => {
    const allowed = tools
      .filter(({ name, annotations }) =>
        mayUseTool(READER, toolKind(name, annotations["readOnlyHint"] === true)),
      )
      .map(({ name }) => name);

    expect(allowed.sort()).toEqual(READING_TOOLS);
  });

  // A webhook sends an account's messages out of the server, so even a client that may send
  // and change cannot see one without managing.
  it("keeps every webhook tool for clients that manage", () => {
    const writer = { ...READER, level: "write" } as const;
    const webhookTools = tools.filter(({ name }) => name.includes("webhook"));

    expect(webhookTools).toHaveLength(7);
    for (const { name, annotations } of webhookTools) {
      const kind = toolKind(name, annotations["readOnlyHint"] === true);
      expect([name, kind, mayUseTool(writer, kind)]).toEqual([name, "manage", false]);
    }
  });

  it("counts a tool that nobody marked as a change", () => {
    expect(toolKind("wa_new_tool", false)).toBe("write");
    expect(mayUseTool(READER, "write")).toBe(false);
    expect(mayUseTool(READER, "manage")).toBe(false);
    expect(mayUseTool({ ...READER, manage: true }, "manage")).toBe(true);
    expect(mayUseTool({ ...READER, level: "write" }, "manage")).toBe(false);
  });
});
