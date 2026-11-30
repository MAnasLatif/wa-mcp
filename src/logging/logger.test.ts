import { describe, expect, it } from "vitest";
import { createLogger, errorFields } from "./logger.js";

describe("errorFields", () => {
  it("names the class of an error and never its message", () => {
    class TargetCloseError extends Error {
      override readonly name = "TargetCloseError";
    }

    expect(errorFields(new TargetCloseError("chat with +15550100"))).toEqual({
      errorName: "TargetCloseError",
    });
    expect(errorFields(new TypeError("private"))).toEqual({ errorName: "TypeError" });
  });

  it("does not trust a name that could carry data", () => {
    const error = new Error("private");
    error.name = "Error for +15550100";

    expect(errorFields(error)).toEqual({ errorName: "Error" });
  });

  it("gives only the type of anything else", () => {
    expect(errorFields("auth timeout")).toEqual({ errorType: "string" });
    expect(errorFields(null)).toEqual({ errorType: "null" });
    expect(errorFields(undefined)).toEqual({ errorType: "undefined" });
  });
});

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
