import { Buffer } from "node:buffer";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Accepts only a bare origin, because links and OAuth metadata are built on top of it. */
function parsePublicUrl(value: string): URL | undefined {
  if (!URL.canParse(value)) {
    return undefined;
  }
  const url = new URL(value);
  const isBareOrigin =
    url.pathname === "/" &&
    url.search === "" &&
    url.hash === "" &&
    url.username === "" &&
    url.password === "";
  return isBareOrigin ? url : undefined;
}

const publicUrlSchema = z.string().transform((value, context) => {
  const url = parsePublicUrl(value);
  if (url === undefined) {
    context.addIssue({
      code: "custom",
      message: "must be a URL with no path, query or credentials",
    });
    return z.NEVER;
  }
  const isLocal = LOCAL_HOSTNAMES.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocal)) {
    context.addIssue({ code: "custom", message: "must use https, except on this computer" });
    return z.NEVER;
  }
  return url;
});

/** The pattern is strict because Buffer.from silently ignores characters that are not base64. */
const encryptionKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9+/]{43}=$/, "must be 32 bytes encoded as base64")
  .transform((value) => Buffer.from(value, "base64"));

const portSchema = z
  .string()
  .regex(/^\d{1,5}$/, "must be a number from 1 to 65535")
  .transform(Number)
  .refine((port) => port >= 1 && port <= 65_535, "must be a number from 1 to 65535");

const credentialSchema = z.string().regex(/^\S+$/, "must not contain spaces");

const environmentSchema = z.object({
  NODE_ENV: z.enum(["development", "staging", "production"], {
    error: "must be development, staging or production",
  }),
  PORT: portSchema.default(3000),
  PUBLIC_URL: publicUrlSchema,
  // The characters of a bearer token, so that hosts such as Render can generate it.
  MCP_ACCESS_TOKEN: z
    .string()
    .regex(/^[A-Za-z0-9._~+/-]{32,256}=*$/, "must be 32 to 256 characters of a bearer token"),
  CHROME_PATH: z.string().refine(isAbsolute, "must be an absolute path"),
  CHROME_SANDBOX: z.enum(["on", "off"], { error: "must be on or off" }).default("on"),
  CHROME_LOW_MEMORY: z.enum(["on", "off"], { error: "must be on or off" }).default("off"),
  KEEP_AWAKE: z.enum(["on", "off"], { error: "must be on or off" }).default("off"),
  DATA_DIRECTORY: z
    .string()
    .default(".wwebjs_auth")
    .transform((path) => resolve(path)),
  // Optional until session storage uses them. Then they become required again.
  R2_ACCOUNT_ID: z
    .string()
    .regex(/^[0-9a-f]{32}$/, "must be 32 hexadecimal characters")
    .optional(),
  R2_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, "must be a valid R2 bucket name")
    .optional(),
  R2_ACCESS_KEY_ID: credentialSchema.optional(),
  R2_SECRET_ACCESS_KEY: credentialSchema.optional(),
  SESSION_ENCRYPTION_KEY: encryptionKeySchema,
});

type ParsedEnvironment = z.output<typeof environmentSchema>;
type VariableName = keyof ParsedEnvironment;

const VARIABLE_NAMES = Object.keys(environmentSchema.shape) as VariableName[];

export interface R2Configuration {
  readonly accountId: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

const R2_NAMES = [
  "R2_ACCOUNT_ID",
  "R2_BUCKET",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
] as const;

export interface Configuration {
  readonly environment: ParsedEnvironment["NODE_ENV"];
  readonly port: number;
  readonly publicUrl: URL;
  readonly accessToken: string;
  readonly chromePath: string;
  /** Off where the host blocks the namespaces that the sandbox of Chromium needs, as in most containers. */
  readonly chromeSandbox: boolean;
  /** Runs Chromium in one process, so that one account fits into 512 MB, as on Render's free plan. */
  readonly chromeLowMemory: boolean;
  /** Requests the public health check every five minutes, so that a free service on Render does not sleep. */
  readonly keepAwake: boolean;
  readonly dataDirectory: string;
  readonly r2: R2Configuration | undefined;
  readonly sessionEncryptionKey: Buffer;
}

/** Lists what is wrong by variable name only, so that it is safe to print and log. */
export class ConfigurationError extends Error {
  override readonly name = "ConfigurationError";
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid configuration:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
    this.problems = problems;
  }
}

/** Docker Compose passes an unset variable as an empty string, so empty counts as missing. */
function readVariables(source: NodeJS.ProcessEnv): Partial<Record<VariableName, string>> {
  const variables: Partial<Record<VariableName, string>> = {};
  for (const name of VARIABLE_NAMES) {
    const value = source[name]?.trim();
    if (value) {
      variables[name] = value;
    }
  }
  // Render provides the public address of a service, so that it need not be set by hand.
  const renderUrl = source["RENDER_EXTERNAL_URL"]?.trim();
  if (variables.PUBLIC_URL === undefined && renderUrl) {
    variables.PUBLIC_URL = renderUrl;
  }
  return variables;
}

/**
 * Reads and validates the whole configuration.
 *
 * @throws {ConfigurationError} when a variable is missing or invalid
 */
export function loadConfiguration(source: NodeJS.ProcessEnv): Configuration {
  const variables = readVariables(source);
  const result = environmentSchema.safeParse(variables);

  if (!result.success) {
    throw new ConfigurationError(
      result.error.issues.map((issue) => {
        const name = String(issue.path[0]);
        return name in variables ? `${name} ${issue.message}` : `${name} is required`;
      }),
    );
  }

  const parsed = result.data;
  const missingR2 = R2_NAMES.filter((name) => parsed[name] === undefined);
  if (missingR2.length > 0 && missingR2.length < R2_NAMES.length) {
    throw new ConfigurationError(
      missingR2.map((name) => `${name} is required when any R2 variable is set`),
    );
  }
  if (parsed.NODE_ENV === "production" && parsed.PUBLIC_URL.protocol !== "https:") {
    throw new ConfigurationError(["PUBLIC_URL must use https in production"]);
  }

  return {
    environment: parsed.NODE_ENV,
    port: parsed.PORT,
    publicUrl: parsed.PUBLIC_URL,
    accessToken: parsed.MCP_ACCESS_TOKEN,
    chromePath: parsed.CHROME_PATH,
    chromeSandbox: parsed.CHROME_SANDBOX === "on",
    chromeLowMemory: parsed.CHROME_LOW_MEMORY === "on",
    keepAwake: parsed.KEEP_AWAKE === "on",
    dataDirectory: parsed.DATA_DIRECTORY,
    r2:
      parsed.R2_ACCOUNT_ID &&
      parsed.R2_BUCKET &&
      parsed.R2_ACCESS_KEY_ID &&
      parsed.R2_SECRET_ACCESS_KEY
        ? {
            accountId: parsed.R2_ACCOUNT_ID,
            bucket: parsed.R2_BUCKET,
            accessKeyId: parsed.R2_ACCESS_KEY_ID,
            secretAccessKey: parsed.R2_SECRET_ACCESS_KEY,
          }
        : undefined,
    sessionEncryptionKey: parsed.SESSION_ENCRYPTION_KEY,
  };
}
