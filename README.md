# express-poppy

Express 4 and 5 middleware for [Personal Agent Protocol (Poppy 1.0)](https://personalagentprotocol.org/docs/1.0/spec) discovery. Serves `/.well-known/poppy.json` and optional [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) OAuth protected-resource metadata at `/.well-known/oauth-protected-resource` so personal AI agents can find your site, APIs, and OAuth server.

Putting a static `poppy.json` under `express.static` breaks down when staging or preview hosts answer with your production domain, or when an SPA catch-all serves `200 text/html` on `/.well-known/oauth-protected-resource` where agents expect a JSON `404`. `express-poppy` checks `Host` per request, returns a JSON `404` on unlisted hosts, and—when `oauth` or `manageOAuthRoute: true` is set—answers `/.well-known/oauth-protected-resource` directly ahead of HTML fallbacks.

Requires Node.js 18.17+ and Express `^4.18.0 || ^5.0.0`. Ships both ESM and CommonJS (`const { poppy } = require("express-poppy")`).

## Install

```sh
npm install express-poppy
```

## Quick start

```ts
// server.ts
import express from "express";
import { poppy } from "express-poppy";

const app = express();

app.use(
  poppy({
    organization: { name: "Example", domain: "example.com" },
    manageOAuthRoute: true,
  }),
);

app.listen(3000);
```

`manageOAuthRoute` defaults to `Boolean(oauth)` (`false` without `oauth`, `true` when `oauth` is configured) so existing OAuth or MCP metadata routers keep working untouched. Passing `manageOAuthRoute: true` when you have no OAuth server makes `/.well-known/oauth-protected-resource` return a JSON `404` instead of falling through to an SPA catch-all; omit it (or pass `manageOAuthRoute: false` when `oauth` is configured) if another router in your app already owns `/.well-known/oauth-protected-resource`.

Test locally by sending your configured `Host` header with `curl` (hitting `127.0.0.1:3000` or `localhost:3000` directly returns `404` because neither is in `hosts`):

```sh
curl -H 'Host: example.com' http://127.0.0.1:3000/.well-known/poppy.json
```

```json
{
  "protocol_version": "1.0",
  "organization": { "name": "Example", "domain": "example.com" },
  "web": {}
}
```

With `manageOAuthRoute: true` above, `GET /.well-known/oauth-protected-resource` with the same `Host` header returns a JSON `404` until `oauth` is configured. To open the URL directly in a browser during local dev, run with `POPPY_HOSTS='["127.0.0.1:3000"]'` (`localhost` is rejected because Poppy requires a dotted domain or canonical IPv4 address).

## Advertising APIs and OAuth

```ts
// server.ts
import express from "express";
import { poppy } from "express-poppy";

const app = express();

app.use(
  poppy({
    organization: {
      name: "Example",
      domain: "example.com",
      logo_uri: "https://example.com/logo.png",
    },
    apis: [
      {
        type: "openapi",
        url: "https://example.com/openapi.json",
        description: "Look up orders",
      },
      {
        type: "mcp",
        url: "https://example.com/mcp",
        description: "Search the catalog",
      },
    ],
    oauth: {
      issuer: "https://auth.example.com",
      scopes_supported: ["orders:read"],
      scopes: { "orders:read": "Read your orders" },
      scope_hints: {
        "orders:read": { changes: "none", personal_data: true },
      },
    },
  }),
);

app.listen(3000);
```

With `oauth` configured, `/.well-known/oauth-protected-resource` returns `200` with `resource: "https://<matched-host>"`, `authorization_servers: [oauth.issuer]`, and optional `scopes_supported` (omit `scopes_supported` or pass `[]` so agents read supported scopes from your issuer's server metadata). `/.well-known/poppy.json` adds `auth: { issuer, scopes, scope_hints }`.

Setting `oauth.disabled: true` keeps `200` issuer discovery active on both endpoints and adds `auth.disabled: true` in `poppy.json` while pausing agent sign-in. Passing scope fields when `oauth.disabled` is `true`, or a non-empty `scopes_supported` list when `manageOAuthRoute` is `false`, throws a `TypeError` at startup.

`web` defaults to `{}` (ordinary signed-out browsing). Set `web.browser_session_endpoint` (an `https://` base URL without a trailing slash, query, or fragment) to advertise a browser session join endpoint, and add `web.unscoped: true` when browser sign-in grants full account access rather than scoped permissions. For API-only or agent-only services with no web UI, set `web: { disabled: true }` alongside `apis` or `agent` (and omit `browser_session_endpoint`).

## Middleware order and SPA catch-alls

Mount `poppy()` at the root after `helmet()`, `cors()`, and `compression()`, and ahead of `express-session`, auth gates, `express.static()`, and SPA catch-alls (`app.get("*", ...)` on Express 4 or `app.get("/{*splat}", ...)` on Express 5). Putting `poppy()` ahead of session middleware keeps `Set-Cookie` off cacheable `200` discovery responses (`Cache-Control: public, max-age=300`, `Vary: Host`), and enabling `manageOAuthRoute: true` on issuerless apps prevents SPA catch-alls from answering `/.well-known/oauth-protected-resource` with `200 text/html` (leave it off or pass `manageOAuthRoute: false` when another router such as `mcpAuthMetadataRouter` serves that path).

Managed routes answer exact `GET` and `HEAD` requests with no query string. Query strings (such as `?v=1`) return `404` JSON with `Cache-Control: no-store`, and other HTTP methods on an allowed host return `405` with `Allow: GET, HEAD`. Leave `cors()` on its default `preflightContinue: false` so CORS `OPTIONS` preflights finish inside `cors()`.

## Options

`poppy(options)` validates configuration at startup and throws a `TypeError` on malformed `https://` URLs, wildcards, or unknown fields:

```ts
type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

export interface PoppyOptions {
  organization: {
    name: string;
    domain: string;      // dotted DNS name or IPv4 without scheme or :443, e.g. "example.com" or "shop.example.com:8443"
    logo_uri?: string;   // https:// URL
  };
  hosts?: readonly string[];      // replaces [organization.domain]; include organization.domain to keep both
  enabled?: boolean;              // default: true; false returns JSON 404 on managed paths
  manageOAuthRoute?: boolean;     // default: Boolean(oauth)
  web?: {
    disabled?: boolean;                // API/agent-only; requires apis or agent and no browser_session_endpoint
    unscoped?: boolean;                // browser sign-in grants full account access
    browser_session_endpoint?: string; // https:// base URL without trailing slash, query, or fragment
  };
  apis?: readonly {
    type: "openapi" | "mcp";
    url: string;         // https:// URL
    description: string;
  }[];
  oauth?: {
    issuer: string;      // https:// issuer URL without query or fragment
    disabled?: boolean;
    scopes_supported?: readonly string[]; // emitted in /.well-known/oauth-protected-resource
    scopes?: Record<string, string>;      // emitted under auth.scopes in /.well-known/poppy.json
    scope_hints?: Record<string, {        // emitted under auth.scope_hints in /.well-known/poppy.json
      changes: "none" | "reversible" | "irreversible";
      personal_data: boolean;
    }>;
  };
  agent?: {
    protocols: readonly {
      type: string;
      endpoint: string;  // https:// URL
      description: string;
      access?: "session" | "signed_in";
    }[];
  };
  tasks?: { endpoint: string }; // https:// URL
  extensions?: Record<string, readonly {
    version: string;
    endpoint?: string;
    [key: string]: Json | undefined;
  }[]>;
  // Maps older versions to https:// URLs on the same host, e.g. { "0.4": "https://example.com/poppy-0.4.json" }.
  // Only valid when a single serving host is configured.
  supported_versions?: Record<string, string>;
}
```

## Multi-host setups, proxies, and runtime overrides

When one Express app serves multiple domains for the same company, list all of them in `hosts`. Each response sets `organization.domain` and the OAuth `resource` to whichever host matched. If one server hosts distinct brands with different `organization.name` values, route by hostname to separate Express routers before calling `poppy()` rather than stacking two `poppy()` middlewares in sequence (the first instance answers unlisted hosts with `404`).

Pass the incoming `Host` header through your reverse proxy intact; `X-Forwarded-Host` is ignored even when Express `trust proxy` is enabled.

Two runtime environment variables override `options.hosts` and `options.enabled` when `poppy()` initializes:

```sh
export POPPY_HOSTS='["shop.example.com","www.example.com"]'

# or disable discovery on a staging deployment:
export POPPY_ENABLED=false
```

`POPPY_HOSTS` expects a JSON array of hostnames and `POPPY_ENABLED` accepts `"true"` or `"false"`. Invalid runtime overrides—malformed JSON, disallowed hosts, values other than `"true"`/`"false"`, or a `POPPY_HOSTS` list that conflicts with single-host `supported_versions`—log a warning and disable discovery so managed paths fail closed with a JSON `404`. If a CDN caches `200` responses in front of Express, include `Host` in the cache key and purge cached documents when disabling discovery.

## Contributing

Requires Node.js 24:

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
```

## License

[MIT](LICENSE)
