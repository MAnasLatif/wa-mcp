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
    R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
    R2_BUCKET: "wa-sessions",
    R2_ACCESS_KEY_ID: "example-access-key-id",
    R2_SECRET_ACCESS_KEY: "example-secret-access-key",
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
      keepAwake: false,
      dataDirectory: "/data",
      r2: {
        accountId: "0123456789abcdef0123456789abcdef",
        bucket: "wa-sessions",
        accessKeyId: "example-access-key-id",
        secretAccessKey: "example-secret-access-key",
      },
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

  it("accepts a configuration without R2, until session storage uses it", () => {
    const variables = validVariables();
    for (const name of ["R2_ACCOUNT_ID", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"]) {
      delete variables[name];
    }

    expect(loadConfiguration(variables).r2).toBeUndefined();
  });

  it("requires every R2 variable when one is set", () => {
    const variables = validVariables();
    delete variables["R2_BUCKET"];
    delete variables["R2_SECRET_ACCESS_KEY"];

    expect(() => loadConfiguration(variables)).toThrow(ConfigurationError);
    expect(problemsWith({ R2_BUCKET: "", R2_SECRET_ACCESS_KEY: " " })).toEqual([
      "R2_BUCKET is required when any R2 variable is set",
      "R2_SECRET_ACCESS_KEY is required when any R2 variable is set",
    ]);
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

  it("reads KEEP_AWAKE", () => {
    expect(loadConfiguration({ ...validVariables(), KEEP_AWAKE: "on" }).keepAwake).toBe(true);
    expect(problemsWith({ KEEP_AWAKE: "true" })).toEqual(["KEEP_AWAKE must be on or off"]);
  });

  it("rejects another value of CHROME_SANDBOX", () => {
    expect(problemsWith({ CHROME_SANDBOX: "no" })).toEqual(["CHROME_SANDBOX must be on or off"]);
  });

  it("ignores surrounding spaces", () => {
    expect(problemsWith({ R2_BUCKET: "  wa-sessions  " })).toEqual([]);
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

  it.each(["ab", "Has-Capitals", "-starts-with-hyphen", "ends-with-hyphen-", "a".repeat(64)])(
    "rejects bucket name %s",
    (bucket) => {
      expect(problemsWith({ R2_BUCKET: bucket })).toEqual([
        "R2_BUCKET must be a valid R2 bucket name",
      ]);
    },
  );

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

  it("uses the address that Render provides when PUBLIC_URL is not set", () => {
    const variables: NodeJS.ProcessEnv = {
      ...validVariables(),
      RENDER_EXTERNAL_URL: "https://wa-mcp.onrender.com",
    };
    delete variables["PUBLIC_URL"];

    expect(loadConfiguration(variables).publicUrl).toEqual(new URL("https://wa-mcp.onrender.com"));
    expect(
      loadConfiguration({ ...variables, PUBLIC_URL: "https://wa.example.com" }).publicUrl.hostname,
    ).toBe("wa.example.com");
  });

  it("never includes a value in the error", () => {
    const secrets = {
      MCP_ACCESS_TOKEN: "leaked-token",
      CHROME_PATH: "leaked-path",
      PUBLIC_URL: "https://user:leaked-password@wa.example.com",
      R2_ACCOUNT_ID: "leaked-account-id",
      R2_ACCESS_KEY_ID: "leaked access key",
      R2_SECRET_ACCESS_KEY: "leaked secret key",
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
