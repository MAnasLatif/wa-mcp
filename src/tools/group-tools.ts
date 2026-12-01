import { z } from "zod";
import type { AccountManager } from "../accounts/account-manager.js";
import { AccountError } from "../accounts/errors.js";
import type { GroupSettings, OutgoingFile } from "../accounts/whatsapp-port.js";
import type { ApprovalStore } from "../approvals/approval-store.js";
import type { Logger } from "../logging/logger.js";
import { safeFileName } from "../media/media-response.js";
import type { ToolRegistration } from "../server/mcp-server.js";
import { ASKS, createAsk } from "./approval-request.js";
import { UNTRUSTED_NOTICE } from "./read-tools.js";
import { accountId, chatId, contactId } from "./schemas.js";
import { MAX_FILE_BYTES } from "./send-tools.js";
import { jsonResult, runTool } from "./tool-result.js";

const READS = { readOnlyHint: true, openWorldHint: true } as const;

const CHANGES = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

const inviteCode = z
  .string()
  .regex(/^(?:https:\/\/chat\.whatsapp\.com\/)?[A-Za-z0-9]{10,40}$/, "Use an invite code or link")
  .transform((value) => value.replace("https://chat.whatsapp.com/", ""))
  .describe("Invite code, or the whole link https://chat.whatsapp.com/<code>");

const phoneNumber = z
  .string()
  .regex(/^\+?[0-9][0-9 ()-]{5,23}$/, "Use digits, with the country code")
  .transform((value) => value.replace(/\D/g, ""))
  .describe("Phone number with country code, for example +92 300 1234567");

const members = z
  .array(contactId)
  .min(1)
  .max(50)
  .refine((ids) => new Set(ids).size === ids.length, "Name each member once");

/** Actions that affect other people or are hard to undo need the owner (D27). */
const NEEDS_APPROVAL = new Set(["remove", "promote", "demote"]);

const ACTION_TITLES: Readonly<Record<string, string>> = {
  remove: "Remove members from a group",
  promote: "Make members group admins",
  demote: "Remove the admin rights of members",
};

/** Reads an image given as base64, for the picture of the account, a group or a channel. */
export function picture(
  base64: string | undefined,
  mimeType: string | undefined,
): OutgoingFile | null {
  if (base64 === undefined) {
    return null;
  }
  const data = Buffer.from(base64, "base64");
  if (data.length === 0 || data.length > MAX_FILE_BYTES || mimeType === undefined) {
    throw new AccountError("Give a JPEG or PNG image of at most 16 MB, with its mime_type.");
  }
  return { data, mimeType, fileName: safeFileName("picture"), sendAs: "auto" };
}

/** Groups, contacts and the account's own profile. */
export function registerGroupTools(
  manager: AccountManager,
  store: ApprovalStore,
  publicUrl: URL,
  logger: Logger,
): ToolRegistration {
  const ask = createAsk(store, publicUrl);
  const accountName = (id: string) =>
    manager.list().find((account) => account.id === id)?.name ?? id;

  return (server) => {
    server.registerTool(
      "wa_get_group_invite",
      {
        title: "Get the invite link of a WhatsApp group",
        description: "Returns the invite link of a group. Only group admins can see it.",
        inputSchema: z.strictObject({ account_id: accountId, chat_id: chatId }),
        annotations: READS,
      },
      (input) =>
        runTool("wa_get_group_invite", logger, async () => {
          const code = await manager.port(input.account_id).getGroupInvite(input.chat_id);
          return jsonResult({ code, link: `https://chat.whatsapp.com/${code}` });
        }),
    );

    server.registerTool(
      "wa_get_invite_info",
      {
        title: "Look up a WhatsApp group invite",
        description: "Says which group an invite code leads to, before joining it.",
        inputSchema: z.strictObject({ account_id: accountId, invite_code: inviteCode }),
        annotations: READS,
      },
      (input) =>
        runTool("wa_get_invite_info", logger, async () =>
          jsonResult({
            notice: UNTRUSTED_NOTICE,
            group: await manager.port(input.account_id).getInviteInfo(input.invite_code),
          }),
        ),
    );

    server.registerTool(
      "wa_get_membership_requests",
      {
        title: "Get the join requests of a WhatsApp group",
        description: "Lists who asked to join a group that needs admin approval to join.",
        inputSchema: z.strictObject({ account_id: accountId, chat_id: chatId }),
        annotations: READS,
      },
      (input) =>
        runTool("wa_get_membership_requests", logger, async () =>
          jsonResult({
            requests: [
              ...(await manager.port(input.account_id).listMembershipRequests(input.chat_id)),
            ],
          }),
        ),
    );

    server.registerTool(
      "wa_update_group",
      {
        title: "Change a WhatsApp group",
        description:
          "Changes the subject, the description or the settings of a group, or replaces its invite link. Fields that are left out stay as they are. Show the owner the changes first.",
        inputSchema: z.strictObject({
          account_id: accountId,
          chat_id: chatId,
          subject: z.string().min(1).max(100).optional(),
          description: z.string().max(2048).optional(),
          only_admins_send: z.boolean().optional().describe("Only admins may send messages"),
          only_admins_edit_info: z.boolean().optional().describe("Only admins may edit the info"),
          only_admins_add_members: z.boolean().optional().describe("Only admins may add members"),
          revoke_invite: z
            .boolean()
            .default(false)
            .describe("Make the current invite link useless and create a new one"),
        }),
        annotations: CHANGES,
      },
      (input) =>
        runTool("wa_update_group", logger, async () => {
          const settings: GroupSettings = {
            ...(input.subject === undefined ? {} : { subject: input.subject }),
            ...(input.description === undefined ? {} : { description: input.description }),
            ...(input.only_admins_send === undefined
              ? {}
              : { messagesAdminsOnly: input.only_admins_send }),
            ...(input.only_admins_edit_info === undefined
              ? {}
              : { infoAdminsOnly: input.only_admins_edit_info }),
            ...(input.only_admins_add_members === undefined
              ? {}
              : { addMembersAdminsOnly: input.only_admins_add_members }),
          };
          if (Object.keys(settings).length === 0 && !input.revoke_invite) {
            throw new AccountError("Name at least one change.");
          }
          const port = manager.port(input.account_id);
          const chat = await port.updateGroup(input.chat_id, settings);
          const code = input.revoke_invite ? await port.revokeGroupInvite(input.chat_id) : null;
          return jsonResult({
            status: "changed",
            chat,
            ...(code === null ? {} : { new_invite_link: `https://chat.whatsapp.com/${code}` }),
          });
        }),
    );

    server.registerTool(
      "wa_set_profile_picture",
      {
        title: "Set a WhatsApp profile picture",
        description:
          "Sets or removes the profile picture of the account, or of a group when chat_id is given. Give the image as base64.",
        inputSchema: z.strictObject({
          account_id: accountId,
          chat_id: chatId.optional().describe("A group. Without it, the account's own picture"),
          image_base64: z.string().max(22_400_000).optional().describe("The image, as base64"),
          mime_type: z.enum(["image/jpeg", "image/png"]).optional(),
          remove: z.boolean().default(false).describe("Remove the picture instead"),
        }),
        annotations: CHANGES,
      },
      (input) =>
        runTool("wa_set_profile_picture", logger, async () => {
          const file = input.remove ? null : picture(input.image_base64, input.mime_type);
          if (!input.remove && file === null) {
            throw new AccountError("Give image_base64 and mime_type, or set remove to true.");
          }
          await manager.port(input.account_id).setPicture(input.chat_id ?? null, file);
          return jsonResult({ status: input.remove ? "removed" : "set" });
        }),
    );

    server.registerTool(
      "wa_join_group",
      {
        title: "Join a WhatsApp group",
        description:
          "Joins a group with an invite code or link. Check it with wa_get_invite_info first.",
        inputSchema: z.strictObject({ account_id: accountId, invite_code: inviteCode }),
        annotations: { ...CHANGES, idempotentHint: false },
      },
      (input) =>
        runTool("wa_join_group", logger, async () =>
          jsonResult({
            status: "joined",
            chat_id: await manager.port(input.account_id).joinGroup(input.invite_code),
          }),
        ),
    );

    server.registerTool(
      "wa_manage_group_members",
      {
        title: "Manage the members of a WhatsApp group",
        description:
          "Adds members, or answers join requests, at once. Removing members and making or unmaking admins affect other people, so they ask the owner to approve on the approval page first.",
        inputSchema: z.strictObject({
          account_id: accountId,
          chat_id: chatId,
          action: z.enum(["add", "approve", "reject", "remove", "promote", "demote"]),
          member_ids: members.describe("Contact IDs of the members or requesters"),
        }),
        annotations: { ...ASKS, destructiveHint: true },
      },
      (input) =>
        runTool("wa_manage_group_members", logger, async () => {
          const port = manager.port(input.account_id);
          const run = async () => ({
            results: [
              ...(await manager
                .port(input.account_id)
                .changeGroupMembers(input.chat_id, input.action, input.member_ids)),
            ],
          });
          if (!NEEDS_APPROVAL.has(input.action)) {
            return jsonResult(await run());
          }
          const group = await port.getChat(input.chat_id);
          return ask(
            {
              title: ACTION_TITLES[input.action] ?? input.action,
              account: accountName(input.account_id),
              details: [
                ["Group", `${group.name} (${group.id})`],
                ["Members", input.member_ids.join("\n")],
              ],
            },
            run,
          );
        }),
    );

    server.registerTool(
      "wa_leave_group",
      {
        title: "Leave a WhatsApp group",
        description: "Asks the owner to approve leaving a group. Nothing happens until then.",
        inputSchema: z.strictObject({ account_id: accountId, chat_id: chatId }),
        annotations: { ...ASKS, destructiveHint: true },
      },
      (input) =>
        runTool("wa_leave_group", logger, async () => {
          const group = await manager.port(input.account_id).getChat(input.chat_id);
          if (!group.isGroup) {
            throw new AccountError("This chat is not a group.");
          }
          return ask(
            {
              title: "Leave a group",
              account: accountName(input.account_id),
              details: [["Group", `${group.name} (${group.id})`]],
            },
            async () => {
              await manager.port(input.account_id).leaveGroup(input.chat_id);
              return { status: "left" };
            },
          );
        }),
    );

    server.registerTool(
      "wa_create_group",
      {
        title: "Create a WhatsApp group",
        description:
          "Asks the owner to approve creating a group with members, because it reaches several people. Nothing happens until then.",
        inputSchema: z.strictObject({
          account_id: accountId,
          name: z.string().min(1).max(100),
          member_ids: members.describe("Contact IDs of the first members"),
        }),
        annotations: ASKS,
      },
      (input) =>
        runTool("wa_create_group", logger, () =>
          ask(
            {
              title: "Create a group",
              account: accountName(input.account_id),
              details: [
                ["Name", input.name],
                ["Members", input.member_ids.join("\n")],
              ],
            },
            async () => {
              const created = await manager
                .port(input.account_id)
                .createGroup(input.name, input.member_ids);
              return { status: "created", chat_id: created.chatId, members: [...created.members] };
            },
          ),
        ),
    );

    server.registerTool(
      "wa_block_contact",
      {
        title: "Block or unblock a WhatsApp contact",
        description:
          "Unblocks a contact at once. Blocking asks the owner to approve first, because it cuts the contact off.",
        inputSchema: z.strictObject({
          account_id: accountId,
          contact_id: contactId,
          blocked: z.boolean().describe("True blocks, false unblocks"),
        }),
        annotations: { ...ASKS, destructiveHint: true },
      },
      (input) =>
        runTool("wa_block_contact", logger, async () => {
          const port = manager.port(input.account_id);
          if (!input.blocked) {
            await port.setBlocked(input.contact_id, false);
            return jsonResult({ status: "unblocked" });
          }
          const contact = await port.getContact(input.contact_id);
          return ask(
            {
              title: "Block a contact",
              account: accountName(input.account_id),
              details: [
                ["Contact", contact.name ?? contact.pushName ?? contact.number],
                ["ID", contact.id],
              ],
            },
            async () => {
              await manager.port(input.account_id).setBlocked(input.contact_id, true);
              return { status: "blocked" };
            },
          );
        }),
    );

    server.registerTool(
      "wa_update_my_profile",
      {
        title: "Change the WhatsApp profile",
        description: "Changes the account's display name or about text.",
        inputSchema: z.strictObject({
          account_id: accountId,
          name: z.string().min(1).max(25).optional(),
          about: z.string().max(139).optional(),
        }),
        annotations: CHANGES,
      },
      (input) =>
        runTool("wa_update_my_profile", logger, async () => {
          if (input.name === undefined && input.about === undefined) {
            throw new AccountError("Name at least one change: name or about.");
          }
          await manager.port(input.account_id).updateMyProfile({
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.about === undefined ? {} : { about: input.about }),
          });
          return jsonResult({ status: "changed" });
        }),
    );

    server.registerTool(
      "wa_save_contact",
      {
        title: "Save a phone number as a WhatsApp contact",
        description:
          "Saves a phone number in the phone's address book, or renames it. Deleting a saved contact asks the owner to approve first.",
        inputSchema: z.strictObject({
          account_id: accountId,
          phone_number: phoneNumber,
          first_name: z.string().max(100).optional(),
          last_name: z.string().max(100).default(""),
          delete: z.boolean().default(false).describe("Delete the saved contact instead"),
        }),
        annotations: { ...ASKS, destructiveHint: true },
      },
      (input) =>
        runTool("wa_save_contact", logger, async () => {
          const port = manager.port(input.account_id);
          if (!input.delete) {
            if (input.first_name === undefined || input.first_name.trim() === "") {
              throw new AccountError("Give the first_name to save.");
            }
            await port.saveContact(input.phone_number, input.first_name, input.last_name);
            return jsonResult({ status: "saved" });
          }
          return ask(
            {
              title: "Delete a saved contact",
              account: accountName(input.account_id),
              details: [["Phone number", `+${input.phone_number}`]],
            },
            async () => {
              await manager.port(input.account_id).deleteSavedContact(input.phone_number);
              return { status: "deleted" };
            },
          );
        }),
    );
  };
}
