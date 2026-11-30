import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { start } from "./startup.js";

function run(variables: NodeJS.ProcessEnv) {
  let stdout = "";
  let stderr = "";
  const exitCode = start(
    variables,
    { write: (text) => (stdout += text) },
    { write: (text) => (stderr += text) },
  );
  return { exitCode, stdout, stderr };
}

describe("start", () => {
  it("exits with 0 when the configuration is valid", () => {
    const result = run({
      NODE_ENV: "development",
      PUBLIC_URL: "http://localhost:3000",
      MCP_ACCESS_TOKEN: "a".repeat(64),
      R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
      R2_BUCKET: "wa-sessions",
      R2_ACCESS_KEY_ID: "example-access-key-id",
      R2_SECRET_ACCESS_KEY: "example-secret-access-key",
      SESSION_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
    });

    expect(result).toEqual({ exitCode: 0, stdout: "Configuration is valid.\n", stderr: "" });
  });

  it("exits with 1 and explains the problem when the configuration is invalid", () => {
    const result = run({});

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Invalid configuration:");
    expect(result.stderr).toContain("  - PUBLIC_URL is required");
  });

  it("does not hide an unexpected error", () => {
    const broken = new Proxy(
      {},
      {
        get: () => {
          throw new TypeError("unexpected");
        },
      },
    );

    expect(() => run(broken)).toThrow(TypeError);
  });
});
