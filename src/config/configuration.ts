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
  // Only the owner knows it, so no client can approve an action on the owner's behalf. It is
  // optional, so one that cannot be used is reported and left out instead of stopping the server.
  OWNER_PASSWORD: z.string().optional(),
});

export const OWNER_PASSWORD_MIN = 4;
export const OWNER_PASSWORD_MAX = 200;

/** From this length on, a password is not worth guessing even without a limit for tries. */
export const OWNER_PASSWORD_RECOMMENDED = 12;

export type OwnerPasswordProblem = "too_short" | "too_long" | "same_as_access_token";

function ownerPasswordProblem(password: string, token: string): OwnerPasswordProblem | undefined {
  // Counts what a person sees as characters, and not their UTF-16 units.
  const length = [...password.normalize("NFC")].length;
  if (length < OWNER_PASSWORD_MIN) {
    return "too_short";
  }
  if (length > OWNER_PASSWORD_MAX) {
    return "too_long";
  }
  // Clients know the token, so a password equal to it would let them approve.
  return password === token ? "same_as_access_token" : undefined;
}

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
  /** Why a password that was set is not used. It names a rule, and never the password. */
  readonly ownerPasswordProblem?: OwnerPasswordProblem;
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
  const password = parsed.OWNER_PASSWORD;
  const problem =
    password === undefined ? undefined : ownerPasswordProblem(password, parsed.MCP_ACCESS_TOKEN);
  if (parsed.NODE_ENV === "production" && parsed.PUBLIC_URL.protocol !== "https:") {
    throw new ConfigurationError(["PUBLIC_URL must use https in production"]);
  }

  return {
    environment: parsed.NODE_ENV,
    port: parsed.PORT,
    publicUrl: parsed.PUBLIC_URL,
    accessToken: parsed.MCP_ACCESS_TOKEN,
    ownerPassword: problem === undefined ? password : undefined,
    ...(problem === undefined ? {} : { ownerPasswordProblem: problem }),
  };
}
