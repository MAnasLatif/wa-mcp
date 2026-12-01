import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import whatsapp from "whatsapp-web.js";
import { type Harness, startHarness } from "../testing/tool-harness.js";
import { isTool, LIBRARY_COVERAGE } from "./library-coverage.js";

/** The classes of whatsapp-web.js whose methods a tool could use. */
const CLASSES = [
  "Client",
  "Message",
  "Chat",
  "GroupChat",
  "Channel",
  "Contact",
  "Broadcast",
  "ClientInfo",
];

/** Every public method that the installed library defines on these classes. */
function libraryMethods(): string[] {
  const library = whatsapp as unknown as Record<string, { prototype: object } | undefined>;
  return CLASSES.flatMap((name) => {
    const prototype = library[name]?.prototype;
    if (prototype === undefined) {
      throw new Error(`whatsapp-web.js no longer exports ${name}`);
    }
    return Object.getOwnPropertyNames(prototype)
      .filter((method) => method !== "constructor" && !method.startsWith("_"))
      .filter(
        (method) => typeof Object.getOwnPropertyDescriptor(prototype, method)?.value === "function",
      )
      .map((method) => `${name}.${method}`);
  });
}

describe("library coverage", () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await startHarness();
  });

  afterAll(async () => {
    await harness.stop();
  });

  it("names every public method of the installed library, and nothing else", () => {
    expect(Object.keys(LIBRARY_COVERAGE).sort()).toEqual(libraryMethods().sort());
  });

  it("names only tools that exist", async () => {
    const tools = new Set(await harness.toolNames());
    const named = Object.values(LIBRARY_COVERAGE).filter(isTool);

    expect(named.filter((tool) => !tools.has(tool))).toEqual([]);
  });

  it("gives a reason for every method without a tool", () => {
    const reasons = Object.values(LIBRARY_COVERAGE).filter((value) => !isTool(value));

    expect(reasons.every((reason) => reason.endsWith(".") && reason.length > 20)).toBe(true);
  });

  it("is listed method by method in docs/ARCHITECTURE.md", async () => {
    const architecture = await readFile(
      new URL("../../docs/ARCHITECTURE.md", import.meta.url),
      "utf8",
    );

    const missing = Object.entries(LIBRARY_COVERAGE).filter(
      ([method, value]) =>
        !architecture.includes(`| \`${method}\` | ${isTool(value) ? `\`${value}\`` : value} |`),
    );
    expect(missing).toEqual([]);
  });
});
