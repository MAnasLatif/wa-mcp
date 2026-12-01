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

const portSchema = z
  .string()
  .regex(/^\d{1,5}$/, "must be a number from 1 to 65535")
  .transform(Number)
  .refine((port) => port >= 1 && port <= 65_535, "must be a number from 1 to 65535");

const environmentSchema = z.object({
  NODE_ENV: z.enum(["development", "staging", "production"], {
    error: "must be development, staging or production",
  }),
  PORT: portSchema.default(3000),
  PUBLIC_URL: publicUrlSchema,
  // The characters of a bearer token, so that hosts can generate it.
  MCP_ACCESS_TOKEN: z
    .string()
    .regex(/^[A-Za-z0-9._~+/-]{32,256}=*$/, "must be 32 to 256 characters of a bearer token"),
  // Only the owner knows it, so no client can approve an action on the owner's behalf.
  OWNER_PASSWORD: z.string().min(12, "must have at least 12 characters").max(200).optional(),
});

type ParsedEnvironment = z.output<typeof environmentSchema>;
type VariableName = keyof ParsedEnvironment;

const VARIABLE_NAMES = Object.keys(environmentSchema.shape) as VariableName[];

export interface Configuration {
  readonly environment: ParsedEnvironment["NODE_ENV"];
  readonly port: number;
  readonly publicUrl: URL;
  readonly accessToken: string;
  /** Approves actions outside the conversation. Without it, such actions are refused. */
  readonly ownerPassword: string | undefined;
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
  // Clients know the token, so a password equal to it would let them approve.
  if (parsed.OWNER_PASSWORD !== undefined && parsed.OWNER_PASSWORD === parsed.MCP_ACCESS_TOKEN) {
    throw new ConfigurationError(["OWNER_PASSWORD must differ from MCP_ACCESS_TOKEN"]);
  }
  if (parsed.NODE_ENV === "production" && parsed.PUBLIC_URL.protocol !== "https:") {
    throw new ConfigurationError(["PUBLIC_URL must use https in production"]);
  }

  return {
    environment: parsed.NODE_ENV,
    port: parsed.PORT,
    publicUrl: parsed.PUBLIC_URL,
    accessToken: parsed.MCP_ACCESS_TOKEN,
    ownerPassword: parsed.OWNER_PASSWORD,
  };
}
