import { readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { AccountError } from "../accounts/errors.js";
import { isMissing } from "../storage/account-store.js";
import { parseJson, writeJsonFile } from "../storage/json-file.js";

const FILE_NAME = "approved-contacts.json";

/** Contacts that one account may approve, so that the file and the list stay readable. */
export const MAX_APPROVED_PER_ACCOUNT = 1_000;

const contactSchema = z.strictObject({
  accountId: z.string(),
  chatId: z.string(),
  /** How the owner approved it, such as +923001234567. */
  label: z.string(),
  approvedAt: z.number(),
});

const fileSchema = z.strictObject({
  version: z.literal(1),
  contacts: z.array(contactSchema),
});

export type ApprovedContact = z.output<typeof contactSchema>;

export type LoadOutcome =
  | { readonly kind: "loaded"; readonly contacts: number }
  /** The name of the file that the damaged list was moved to, in the same folder. */
  | { readonly kind: "damaged"; readonly movedTo: string };

/**
 * Contacts that the owner approved for an account outside the conversation, so that clients may
 * write to them like to an existing chat (decision D42). Kept on the data volume, so that the
 * approval survives restarts, and forgotten with the account.
 */
export class ApprovedContacts {
  readonly #directory: string;
  readonly #onSaveFailed: () => void;
  readonly #now: () => number;
  /** By account, then by chat ID. */
  readonly #contacts = new Map<string, Map<string, ApprovedContact>>();
  #saving: Promise<void> = Promise.resolve();
  #isWaiting = false;

  constructor(directory: string, onSaveFailed: () => void, now: () => number = Date.now) {
    this.#directory = directory;
    this.#onSaveFailed = onSaveFailed;
    this.#now = now;
  }

  /** Reads the list. A damaged list is moved aside, so that the next write does not destroy it. */
  async load(): Promise<LoadOutcome> {
    let text: string;
    try {
      text = await readFile(join(this.#directory, FILE_NAME), "utf8");
    } catch (error) {
      if (isMissing(error)) {
        return { kind: "loaded", contacts: 0 };
      }
      throw error;
    }
    const parsed = fileSchema.safeParse(parseJson(text));
    if (!parsed.success) {
      const movedTo = `${FILE_NAME}.damaged-${this.#now()}`;
      await rename(join(this.#directory, FILE_NAME), join(this.#directory, movedTo));
      return { kind: "damaged", movedTo };
    }
    for (const contact of parsed.data.contacts) {
      this.#of(contact.accountId).set(contact.chatId, contact);
    }
    return { kind: "loaded", contacts: parsed.data.contacts.length };
  }

  /** How the owner approved a contact of the account, or undefined for one never approved. */
  labelOf(accountId: string, chatId: string): string | undefined {
    return this.#contacts.get(accountId)?.get(chatId)?.label;
  }

  /** The approved contacts of an account, newest first. */
  list(accountId: string): readonly ApprovedContact[] {
    return [...(this.#contacts.get(accountId)?.values() ?? [])].sort(
      (left, right) => right.approvedAt - left.approvedAt,
    );
  }

  /**
   * Approves contacts for an account. A contact approved again keeps its first approval.
   *
   * @throws {AccountError} when the account would have too many
   */
  add(
    accountId: string,
    contacts: ReadonlyArray<{ readonly chatId: string; readonly label: string }>,
  ): void {
    const known = this.#of(accountId);
    const fresh = contacts.filter(({ chatId }) => !known.has(chatId));
    if (known.size + fresh.length > MAX_APPROVED_PER_ACCOUNT) {
      throw new AccountError(
        `An account can have at most ${MAX_APPROVED_PER_ACCOUNT} approved contacts. Remove some with wa_remove_approved_contact first.`,
      );
    }
    for (const { chatId, label } of fresh) {
      known.set(chatId, { accountId, chatId, label, approvedAt: this.#now() });
    }
    if (fresh.length > 0) {
      this.#save();
    }
  }

  /** Takes an approval back. Returns false for a contact that was not approved. */
  remove(accountId: string, chatId: string): boolean {
    const removed = this.#contacts.get(accountId)?.delete(chatId) === true;
    if (removed) {
      this.#save();
    }
    return removed;
  }

  /** Forgets every approval of an account, when the account is removed. */
  forgetAccount(accountId: string): void {
    if (this.#contacts.delete(accountId)) {
      this.#save();
    }
  }

  /** Waits for the last write, so that a clean stop keeps every approval. */
  async settle(): Promise<void> {
    await this.#saving;
  }

  #of(accountId: string): Map<string, ApprovedContact> {
    let contacts = this.#contacts.get(accountId);
    if (contacts === undefined) {
      contacts = new Map();
      this.#contacts.set(accountId, contacts);
    }
    return contacts;
  }

  /** Writes run one after another, and several changes meanwhile make one write. */
  #save(): void {
    if (this.#isWaiting) {
      return;
    }
    this.#isWaiting = true;
    this.#saving = this.#saving
      .then(() => {
        this.#isWaiting = false;
        return writeJsonFile(this.#directory, FILE_NAME, {
          version: 1,
          contacts: [...this.#contacts.values()].flatMap((contacts) => [...contacts.values()]),
        });
      })
      .catch(() => this.#onSaveFailed());
  }
}
