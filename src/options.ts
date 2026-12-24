import { createResponder, parseOptions, PoppyConfigError } from "poppy-core";

export interface Protocol {
  type: string;
  endpoint: string;
  description: string;
  access?: "session" | "signed_in" | undefined;
}

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

export interface Extension {
  version: string;
  endpoint?: string | undefined;
  [key: string]: Json | undefined;
}

export interface Api {
  /** The protocol the endpoint implements. */
  type: "openapi" | "mcp";
  /** Absolute HTTPS URL of the schema or MCP server. */
  url: string;
  /** What the Personal Agent can do here. */
  description: string;
}

export interface ScopeHint {
  /** Most consequential action allowed by this scope. */
  changes: "none" | "reversible" | "irreversible";
  /** Whether any action shows or changes personal data. */
  personal_data: boolean;
}

export interface OAuth {
  /** Exact HTTPS issuer identifier, without query or fragment. */
  issuer: string;
  /** Keep issuer identity but offer no agent sign-in. */
  disabled?: boolean | undefined;
  /** Scope tokens in managed RFC 9728 metadata. */
  scopes_supported?: readonly string[] | undefined;
  /** Descriptions for scopes not already described by OpenAPI. */
  scopes?: Record<string, string> | undefined;
  /** Optional consequences for each scope, published alongside descriptions. */
  scope_hints?: Record<string, ScopeHint> | undefined;
}

/** Public Poppy 1.0 declarations. Never put credentials in these options. */
export interface PoppyOptions {
  protocol_version?: "1.0" | undefined;
  /** Other discovery documents on the same host. */
  supported_versions?: Record<string, string> | undefined;
  agent?: { protocols: readonly Protocol[] } | undefined;
  tasks?: { endpoint: string } | undefined;
  extensions?: Record<string, readonly Extension[]> | undefined;
  /** Company identity. */
  organization: {
    /** Public display name. */
    name: string;
    /** Exact host without scheme, path or :443. */
    domain: string;
    /** Absolute HTTPS logo URL. */
    logo_uri?: string | undefined;
  };
  /** Serve discovery. Defaults to true; POPPY_ENABLED overrides it. */
  enabled?: boolean | undefined;
  /** Exact hosts, replacing the organization domain. POPPY_HOSTS overrides this list. */
  hosts?: readonly string[] | undefined;
  /** Manage protected resource metadata. Defaults to true only when oauth is supplied. */
  manageOAuthRoute?: boolean | undefined;
  /** Defaults to signed-out browsing. */
  web?:
    | {
        /** Requires an API or Company Agent and no browser join. */
        disabled?: boolean | undefined;
        /** Browser sign-in grants full account access. Requires browser join. */
        unscoped?: boolean | undefined;
        /** HTTPS base URL of your existing browser join flow. */
        browser_session_endpoint?: string | undefined;
      }
    | undefined;
  /** Existing Session-aware APIs, each with an HTTPS URL and short description. */
  apis?: readonly Api[] | undefined;
  /** Existing issuer. Without one the managed RFC 9728 route returns 404. */
  oauth?: OAuth | undefined;
}

export function configure(options: PoppyOptions, env: NodeJS.ProcessEnv) {
  const { POPPY_ENABLED: flag, POPPY_HOSTS: hosts } = env;
  let { enabled = true } = options;
  if (flag !== undefined) {
    if (flag !== "true" && flag !== "false")
      console.warn("[express-poppy] Invalid POPPY_ENABLED; discovery disabled");
    enabled = flag === "true";
  }
  try {
    if (hosts !== undefined && enabled) {
      try {
        return createResponder(
          parseOptions({ ...options, enabled, hosts: JSON.parse(hosts) }, { rootOnly: true }),
        );
      } catch (error) {
        if (!(
          error instanceof SyntaxError ||
          (error instanceof PoppyConfigError && /^(hosts|supported_versions)\b/.test(error.field))
        ))
          throw error;
        console.warn("[express-poppy] Invalid POPPY_HOSTS; discovery disabled");
        enabled = false;
      }
    }
    return createResponder(parseOptions({ ...options, enabled }, { rootOnly: true }));
  } catch (error) {
    if (error instanceof RangeError && options.extensions) {
      throw new TypeError(`[express-poppy] ${circularField(options.extensions)}: expected JSON`);
    }
    if (!(error instanceof PoppyConfigError)) throw error;
    let field = error.field.replace(/\[(\d+)\]/g, ".$1");
    if (
      field.startsWith("hosts.") &&
      Array.isArray(options.hosts) &&
      options.hosts.includes(undefined)
    )
      field = "hosts";
    if (
      field === "oauth" &&
      options.manageOAuthRoute === false &&
      options.oauth?.scopes_supported?.length
    )
      field = "oauth.scopes_supported";
    if (field.startsWith("extensions.mediated-sign-in.")) {
      if (!options.oauth || options.oauth.disabled) field = "extensions.mediated-sign-in";
      else if (
        field.endsWith(".scopes") &&
        !options.extensions?.["mediated-sign-in"]?.[Number(field.split(".")[2])]?.fields
      )
        field = field.replace(/\.scopes$/, ".fields");
    }
    throw new TypeError(`[express-poppy] ${field}${error.message.slice(error.field.length)}`);
  }
}

// Only walk the original options on recursion failure, without invoking JSON serialization hooks.
function circularField(
  value: unknown,
  path = "extensions",
  parents = new Set<object>(),
): string | undefined {
  if (!value || typeof value !== "object") return;
  if (parents.has(value)) return path;
  parents.add(value);
  for (const [key, item] of Object.entries(value)) {
    const cycle = circularField(item, `${path}.${key}`, parents);
    if (cycle) return cycle;
  }
  parents.delete(value);
}
