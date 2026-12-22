# express-poppy

Express 4 and 5 middleware for [Personal Agent Protocol (Poppy 1.0)](https://personalagentprotocol.org/docs/1.0/spec) discovery, letting personal AI agents find your site, APIs, and OAuth server. It serves `/.well-known/poppy.json` and optional [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) OAuth protected-resource metadata at `/.well-known/oauth-protected-resource`.

Serving a static `poppy.json` from `express.static` breaks down when staging or preview hosts answer with your production domain, or when an SPA catch-all returns `200 text/html` on `/.well-known/oauth-protected-resource` where agents expect a JSON `404`. `express-poppy` checks the incoming `Host` header on each request and returns `404` JSON on unlisted hosts.

Requires Node.js 18.17+ and Express `^4.18.0 || ^5.0.0`. Supports both ESM and CommonJS (`const { poppy } = require("express-poppy")`).

## Install

```sh
npm install express-poppy
```

## Quick start

```ts
import express from "express";
import { poppy } from "express-poppy";

const app = express();

app.use(
  poppy({
    organization: { name: "Example", domain: "example.com" },
  }),
);

app.listen(3000);
```

Test locally by passing your configured `Host` header to `curl` (hitting `127.0.0.1:3000` or `localhost:3000` directly returns `404` because neither is in your allowed hosts):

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

`web: {}` advertises ordinary signed-out web browsing. If you want to open the URL in a browser locally, add `hosts: ["127.0.0.1:3000"]` during dev (Poppy requires a dotted domain or canonical IPv4 address, so `localhost` is rejected).

## Advertising APIs and OAuth

```ts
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
```

With `oauth` configured, the two routes return:

```jsonc
// GET /.well-known/oauth-protected-resource -> 200
{
  "resource": "https://example.com",
  "authorization_servers": ["https://auth.example.com"],
  "scopes_supported": ["orders:read"]
}

// GET /.well-known/poppy.json -> 200
{
  "protocol_version": "1.0",
  "organization": {
    "name": "Example",
    "domain": "example.com",
    "logo_uri": "https://example.com/logo.png"
  },
  "web": {},
  // ...apis, plus:
  "auth": {
    "issuer": "https://auth.example.com",
    "scopes": { "orders:read": "Read your orders" },
    "scope_hints": {
      "orders:read": { "changes": "none", "personal_data": true }
    }
  }
}
```

`scopes_supported` is optional: omitting it (or passing `[]`) leaves that key out of `oauth-protected-resource` so agents read supported scopes from your OAuth issuer's own server metadata.

Setting `oauth.disabled: true` keeps `200` issuer discovery active on both endpoints and adds `auth.disabled: true` in `poppy.json` (useful when pausing agent sign-in while keeping your canonical issuer identity live). Passing a non-empty `scopes_supported` array when `oauth.disabled` is `true` or `manageOAuthRoute` is `false` throws a `TypeError` at startup.

## Middleware order and SPA catch-alls

Mount `poppy()` at the root after `helmet()`, `cors()`, and `compression()`, and ahead of session middleware, auth gates, `express.static()`, and SPA catch-alls. Putting `poppy()` ahead of `express-session` prevents `Set-Cookie` from landing on cacheable `200` discovery responses (`Cache-Control: public, max-age=300`, `Vary: Host`).

By default, `manageOAuthRoute` turns on automatically when `oauth` is provided and stays `false` when `oauth` is omitted, so existing OAuth or MCP routers (`mcpAuthMetadataRouter`) keep working untouched:

- If your app has **no OAuth server** and mounts an HTML SPA catch-all (`app.get("*", ...)` on Express 4 or `app.get("/{*splat}", ...)` on Express 5), pass `manageOAuthRoute: true`. Poppy agents probe `/.well-known/oauth-protected-resource` during discovery and expect a JSON `404` when there is no issuer rather than a `200 text/html` page.
- If you **configure `oauth`** here while another router in your app already serves `/.well-known/oauth-protected-resource`, pass `manageOAuthRoute: false` so `poppy()` only handles `/.well-known/poppy.json`.

Managed routes answer exact `GET` and `HEAD` requests with no query string. Requests with a query string (such as `?v=1`) return `404` JSON with `Cache-Control: no-store`, and other HTTP methods on an allowed host return `405` with `Allow: GET, HEAD`. Leave `cors()` on its default `preflightContinue: false` so CORS `OPTIONS` preflights finish inside `cors()`.

## Options

`poppy(options)` validates your configuration at startup and throws a `TypeError` on malformed `https://` URLs, wildcards, or unknown fields:

```ts
type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

export interface PoppyOptions {
  organization: {
    name: string;
    domain: string;      // dotted DNS name or IPv4 without scheme or :443, e.g. "example.com" or "shop.example.com:8443"
    logo_uri?: string;   // https:// URL
  };
  hosts?: readonly string[];      // replaces [organization.domain]; list organization.domain too to keep both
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
  // Maps older protocol versions to full https:// URLs on the same host, e.g. { "0.4": "https://example.com/poppy-0.4.json" }.
  // Only valid when a single serving host is configured.
  supported_versions?: Record<string, string>;
}
```

## Multi-host setups, proxies, and environment overrides

When one Express app serves multiple domains for the same company, list all of them in `hosts`, e.g. `["example.com", "shop.example.com:8443"]`. Each response sets `organization.domain` and the OAuth `resource` to whichever host matched. If a single server hosts distinct brands with different `organization.name` values, route by hostname to separate Express routers before calling `poppy()` rather than stacking two `poppy()` middlewares in sequence (the first instance returns `404` on hosts not in its own list).

Preserve the incoming `Host` header at your reverse proxy; `X-Forwarded-Host` is ignored even when Express `trust proxy` is enabled.

Two environment variables override `options.hosts` and `options.enabled` when `poppy()` is registered at startup:

```sh
export POPPY_HOSTS='["shop.example.com","www.example.com"]'

# or disable discovery on a staging deployment:
export POPPY_ENABLED=false
```

`POPPY_HOSTS` expects a JSON array of hostnames, and `POPPY_ENABLED` accepts `"true"` or `"false"`. Malformed values (or a `POPPY_HOSTS` override that conflicts with `supported_versions`) log a startup warning and disable discovery so managed paths return `404` JSON. If a CDN caches `200` responses in front of Express, include `Host` in the cache key and purge cached documents when disabling discovery.

## Contributing

Requires Node.js 24:

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
```

## License

[MIT](LICENSE)
