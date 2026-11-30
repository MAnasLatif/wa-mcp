import { describe, expect, it } from "vitest";
import { createLogger } from "./logger.js";

describe("createLogger", () => {
  it("writes one line of JSON for each event", () => {
    const lines: string[] = [];
    const logger = createLogger({ write: (line: string) => lines.push(line) > 0 });

    logger.info("first", { status: 200 });
    logger.error("second\nline");

    expect(lines.map((line) => JSON.parse(line))).toMatchObject([
      { level: "info", event: "first", status: 200, time: expect.any(String) },
      { level: "error", event: "second\nline" },
    ]);
    expect(lines.every((line) => line.indexOf("\n") === line.length - 1)).toBe(true);
  });
});
