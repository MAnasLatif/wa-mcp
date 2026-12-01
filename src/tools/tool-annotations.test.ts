import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, startHarness } from "../testing/tool-harness.js";

/** Tools that only read. Every other tool sends or changes something. */
const READING = /^wa_(list|get|read|search|find)_/;

describe("tool annotations", () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await startHarness();
  });

  afterAll(async () => {
    await harness.stop();
  });

  // Clients ask the owner before a tool that is not read-only, so a wrong mark would let a
  // send or a change run without that prompt (threat model, A malicious or misled client).
  it("marks only reading tools as read-only, and every other tool as a change", async () => {
    const tools = await harness.tools();

    expect(tools.length).toBeGreaterThan(60);
    for (const { name, annotations } of tools) {
      expect([name, annotations["readOnlyHint"]]).toEqual([name, READING.test(name)]);
    }
  });

  it("marks every tool that deletes, removes or leaves as destructive", async () => {
    const destructive = (await harness.tools())
      .filter(({ annotations }) => annotations["destructiveHint"] === true)
      .map(({ name }) => name);

    for (const name of [
      "wa_delete_message",
      "wa_delete_chat",
      "wa_delete_status",
      "wa_leave_group",
      "wa_remove_account",
    ]) {
      expect(destructive).toContain(name);
    }
  });
});
