import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { ConfigurationError, loadConfiguration } from "./configuration.js";

const KEY_BYTES = Buffer.alloc(32, 7);
const ACCESS_TOKEN = "a".repeat(64);

function validVariables(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production",
    PORT: "8080",
    PUBLIC_URL: "https://wa.example.com",
    MCP_ACCESS_TOKEN: ACCESS_TOKEN,
    CHROME_PATH: "/usr/bin/chromium",
    DATA_DIRECTORY: "/data",
    SESSION_ENCRYPTION_KEY: KEY_BYTES.toString("base64"),
  };
}

function problemsWith(overrides: NodeJS.ProcessEnv): readonly string[] {
  try {
    loadConfiguration({ ...validVariables(), ...overrides });
  } catch (error) {
    if (error instanceof ConfigurationError) {
      return error.problems;
    }
    throw error;
  }
  return [];
}

describe("loadConfiguration", () => {
  it("returns the typed configuration", () => {
    const configuration = loadConfiguration(validVariables());

    expect(configuration).toEqual({
      environment: "production",
      port: 8080,
      publicUrl: new URL("https://wa.example.com"),
      accessToken: ACCESS_TOKEN,
      chromePath: "/usr/bin/chromium",
      chromeSandbox: true,
      chromeLowMemory: false,
      dataDirectory: "/data",
      sessionEncryptionKey: KEY_BYTES,
    });
  });

  it("uses port 3000 when PORT is not set", () => {
    const variables = validVariables();
    delete variables["PORT"];

    expect(loadConfiguration(variables).port).toBe(3000);
  });

  it("uses a folder in the working directory when DATA_DIRECTORY is not set", () => {
    const variables = validVariables();
    delete variables["DATA_DIRECTORY"];

    expect(loadConfiguration(variables).dataDirectory).toBe(`${process.cwd()}/.wwebjs_auth`);
  });

  it.each(["chromium", "./chromium", "bin/chromium"])("rejects browser path %s", (path) => {
    expect(problemsWith({ CHROME_PATH: path })).toEqual(["CHROME_PATH must be an absolute path"]);
  });

  it.each([
    ["on", true],
    ["off", false],
  ])("reads CHROME_SANDBOX=%s", (value, expected) => {
    expect(loadConfiguration({ ...validVariables(), CHROME_SANDBOX: value }).chromeSandbox).toBe(
      expected,
    );
  });

  it.each([
    ["on", true],
    ["off", false],
  ])("reads CHROME_LOW_MEMORY=%s", (value, expected) => {
    expect(
      loadConfiguration({ ...validVariables(), CHROME_LOW_MEMORY: value }).chromeLowMemory,
    ).toBe(expected);
    expect(problemsWith({ CHROME_LOW_MEMORY: "yes" })).toEqual([
      "CHROME_LOW_MEMORY must be on or off",
    ]);
  });

  it("ignores variables that it no longer reads", () => {
    const variables: NodeJS.ProcessEnv = {
      ...validVariables(),
      KEEP_AWAKE: "on",
      RENDER_EXTERNAL_URL: "https://wa-mcp.onrender.com",
      R2_BUCKET: "Not A Valid Bucket",
      R2_SECRET_ACCESS_KEY: "has spaces",
    };

    expect(loadConfiguration(variables)).not.toHaveProperty("keepAwake");
    expect(loadConfiguration(variables)).not.toHaveProperty("r2");
    expect(problemsWith({ ...variables, PUBLIC_URL: "" })).toEqual(["PUBLIC_URL is required"]);
  });

  it("rejects another value of CHROME_SANDBOX", () => {
    expect(problemsWith({ CHROME_SANDBOX: "no" })).toEqual(["CHROME_SANDBOX must be on or off"]);
  });

  it("ignores surrounding spaces", () => {
    expect(loadConfiguration({ ...validVariables(), PORT: "  8080  " }).port).toBe(8080);
  });

  it.each(["NODE_ENV", "PUBLIC_URL", "MCP_ACCESS_TOKEN", "CHROME_PATH", "SESSION_ENCRYPTION_KEY"])(
    "requires %s",
    (name) => {
      const variables = validVariables();
      delete variables[name];

      expect(() => loadConfiguration(variables)).toThrow(`${name} is required`);
      expect(problemsWith({ [name]: "" })).toEqual([`${name} is required`]);
      expect(problemsWith({ [name]: "   " })).toEqual([`${name} is required`]);
    },
  );

  it("reports every problem at once", () => {
    expect(problemsWith({ PUBLIC_URL: "", PORT: "0", NODE_ENV: "test" })).toEqual([
      "NODE_ENV must be development, staging or production",
      "PORT must be a number from 1 to 65535",
      "PUBLIC_URL is required",
    ]);
  });

  it.each(["0", "65536", "99999", "-1", "80.5", "1e3", "abc", "0x50"])(
    "rejects port %s",
    (port) => {
      expect(problemsWith({ PORT: port })).toEqual(["PORT must be a number from 1 to 65535"]);
    },
  );

  it.each(["1", "65535"])("accepts port %s", (port) => {
    expect(problemsWith({ PORT: port })).toEqual([]);
  });

  it.each([
    "not a url",
    "https://wa.example.com/path",
    "https://wa.example.com/?query=1",
    "https://wa.example.com/#fragment",
    "https://user:password@wa.example.com",
  ])("rejects public URL %s", (url) => {
    expect(problemsWith({ PUBLIC_URL: url })).toEqual([
      "PUBLIC_URL must be a URL with no path, query or credentials",
    ]);
  });

  it.each(["http://wa.example.com", "ftp://localhost", "http://localhost.example.com"])(
    "rejects insecure public URL %s",
    (url) => {
      expect(problemsWith({ NODE_ENV: "development", PUBLIC_URL: url })).toEqual([
        "PUBLIC_URL must use https, except on this computer",
      ]);
    },
  );

  it.each(["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000"])(
    "accepts %s during development only",
    (url) => {
      expect(problemsWith({ NODE_ENV: "development", PUBLIC_URL: url })).toEqual([]);
      expect(problemsWith({ NODE_ENV: "production", PUBLIC_URL: url })).toEqual([
        "PUBLIC_URL must use https in production",
      ]);
    },
  );

  it.each([
    ["31 bytes", Buffer.alloc(31).toString("base64")],
    ["33 bytes", Buffer.alloc(33).toString("base64")],
    ["hexadecimal", Buffer.alloc(32).toString("hex")],
    ["invalid characters", `${"!".repeat(43)}=`],
  ])("rejects an encryption key with %s", (_description, key) => {
    expect(problemsWith({ SESSION_ENCRYPTION_KEY: key })).toEqual([
      "SESSION_ENCRYPTION_KEY must be 32 bytes encoded as base64",
    ]);
  });

  it.each([
    "a".repeat(31),
    "a".repeat(257),
    `${"a".repeat(40)} b`,
    `${"a".repeat(40)},b`,
    `${"a".repeat(40)}"`,
    `=${"a".repeat(40)}`,
  ])("rejects an access token that is too short, too long or has other characters", (token) => {
    expect(problemsWith({ MCP_ACCESS_TOKEN: token })).toEqual([
      "MCP_ACCESS_TOKEN must be 32 to 256 characters of a bearer token",
    ]);
  });

  it.each([
    "a".repeat(32),
    "Zm9vYmFyLWJhei1xdXV4LTEyMzQ1Njc4OTAxMjM0NTY3OA==",
    "abc.DEF_123~+/-".repeat(3),
  ])("accepts the access token %s", (token) => {
    expect(problemsWith({ MCP_ACCESS_TOKEN: token })).toEqual([]);
  });

  it("never includes a value in the error", () => {
    const secrets = {
      MCP_ACCESS_TOKEN: "leaked-token",
      CHROME_PATH: "leaked-path",
      PUBLIC_URL: "https://user:leaked-password@wa.example.com",
      SESSION_ENCRYPTION_KEY: "leaked-encryption-key",
    };

    expect.assertions(3);
    try {
      loadConfiguration({ ...validVariables(), ...secrets });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigurationError);
      expect((error as ConfigurationError).problems).toHaveLength(Object.keys(secrets).length);
      expect(`${error}${JSON.stringify(error)}${(error as Error).stack}`).not.toContain("leaked");
    }
  });
});
