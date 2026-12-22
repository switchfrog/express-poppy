# express-poppy

```sh
npm install express-poppy
```

Publish [Personal Agent Protocol 1.0](https://personalagentprotocol.org/docs/1.0/spec) discovery from an Express 4 or 5 app. Add this at the application root **before sessions, cookies, authentication, static files and SPA fallbacks**:

```ts
import { poppy } from "express-poppy";

app.use(poppy({ organization: { name: "Example", domain: "example.com" } }));
```

**Already serving OAuth or MCP metadata?** The quickstart leaves `/.well-known/oauth-protected-resource` to your application. If you have no issuer and a catch-all route, add `manageOAuthRoute: true` to the options above so that path returns a JSON 404 instead of HTML.

Check a local app listening on port 3000:

```sh
curl -i -H 'Host: example.com' http://127.0.0.1:3000/.well-known/poppy.json
```

Replace the name and domain, deploy over HTTPS and open `https://example.com/.well-known/poppy.json`. You should see:

```json
{
  "protocol_version": "1.0",
  "organization": { "name": "Example", "domain": "example.com" },
  "web": {}
}
```

This offers signed-out browsing. It doesn't authenticate anyone, verify Sessions, set cookies or send telemetry. Only publish public information. Requires Node 18.17+ and Express `^4.18.0 || ^5.0.0`. CommonJS: `const { poppy } = require("express-poppy")`.

## Routes and middleware order

- GET and HEAD work at `/.well-known/poppy.json` and, when managed, `/.well-known/oauth-protected-resource`. Managed paths reject queries. Other paths call `next()`. If your MCP `mcpAuthMetadataRouter` or OAuth server owns metadata, keep its route before the SPA and set `manageOAuthRoute: false` when supplying `oauth`.
- Put Helmet, CORS and compression before Poppy to include their headers. CORS answers OPTIONS itself unless you set `preflightContinue: true`. Other methods reaching Poppy on allowed hosts receive 405 with `Allow: GET, HEAD`. Use `app.get("*", ...)` on Express 4 or `app.get("/{*splat}", ...)` on Express 5 **after** Poppy.
- Successes are public for five minutes and vary by Host. Mount before session middleware to keep cookies off cacheable responses. Compression handles GET encoding; HEAD has no body and omits the identity length when a client advertises compression. Keep both paths out of CDN rewrite and cache overrides. Purge cached successes if disabling discovery immediately.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `organization` | Required | Public `name`, `domain` and optional `logo_uri` |
| `enabled` | `true` | When false, managed routes still return JSON 404 |
| `hosts` | Organization domain | Exact allowed authorities, including non-default ports |
| `oauth` | Omitted | Existing issuer and optional scopes, hints and sign-in policy |
| `manageOAuthRoute` | True only with `oauth` | Publish protected resource metadata, or return 404 without an issuer |
| `web` | `{}` | Signed-out browsing unless disabled or configured for browser join |
| `apis`, `agent`, `tasks`, `extensions` | Omitted | Existing interfaces and capabilities |
| `protocol_version`, `supported_versions` | `"1.0"`, omitted | Published version and links to other documents |

## Hosts and deployments

By default only the organization's domain is allowed. Use `hosts: ["example.com", "shop.example.com:8443"]` to **replace** that list. Each response identifies the exact serving host. Use dotted DNS names or canonical IPv4, no wildcard, scheme, path or default port. An incoming `:443` matches the default port. Preserve the public Host header at your proxy: forwarded host headers are ignored even with Express trust proxy enabled.

For multiple brands, route each host to its own Express app or router before calling Poppy. Don’t chain middleware instances: the first one rejects unlisted hosts. Only list publicly reachable production URLs; syntactic validation permits private IPv4 addresses for local testing.

Options are checked when you register the middleware. Invalid options throw a field-specific TypeError. Environment variables are read at registration, not per request:

- `POPPY_ENABLED=false` disables both managed routes; `true` overrides `enabled: false`.
- `POPPY_HOSTS='["shop.example.com"]'` replaces the allowlist with a JSON array.

Restart after changes. Malformed overrides (including empty strings) warn at registration and disable discovery. Disabled discovery and unlisted hosts return JSON 404 on managed paths with `Cache-Control: no-store`. An empty configured `hosts` list is an error.

## Existing APIs and sign-in

Replace the earlier `app.use` call:

```ts
app.use(
  poppy({
    organization: { name: "Example", domain: "example.com" },
    apis: [
      { type: "openapi", url: "https://example.com/openapi.json", description: "Look up orders" },
    ],
    oauth: {
      issuer: "https://auth.example.com",
      scopes_supported: ["orders:read"],
      scopes: { "orders:read": "Read your orders" },
      scope_hints: { "orders:read": { changes: "none", personal_data: true } },
    },
  }),
);
```

`oauth` publishes `auth` in Poppy and [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) metadata with the HTTPS resource origin and issuer. Scope descriptions and hints stay in `auth`; only a nonempty `scopes_supported` list goes into resource metadata. Use the exact issuer (no query, fragment or `:443`). Its authorization server metadata must list each resource origin, such as `https://example.com`, in `protected_resources`.

Use `none`, `reversible` or `irreversible` for `scope_hints.changes`, and a boolean for `personal_data`. Set `oauth.disabled: true` to retain issuer identity (managed metadata still returns 200) without offering sign-in, or `manageOAuthRoute: false` to leave the metadata path entirely to the app. Omit `scopes_supported` in either case. No token endpoint or sign-in flow is implemented here.

## Other declarations

Use the exported `PoppyOptions` type. These declarations describe services you already operate:

- `organization.logo_uri`, OpenAPI and MCP URLs, and endpoints must be absolute HTTPS URLs without credentials or fragments.
- `web.browser_session_endpoint` is the browser join base, without a query or trailing slash. If you also offer sign-in, support `poppy:browser-sign-in`. When that grants full account access, set `web.unscoped: true` and make full access explicit in the scope description and Direct or Device Sign-In consent. Set `web.disabled: true` only with an API or Company Agent and no join endpoint.
- `agent.protocols` entries have a type, endpoint and description. A `poppy` entry may specify `access: "session"` or `"signed_in"`; the latter and Mediated Sign-In require an enabled issuer. `tasks.endpoint` points to your tasks service.
- `extensions` maps standard or domain-prefixed names to versioned declarations, for example `{ "example.com/gift-wrap": [{ version: "1", endpoint: "https://example.com/gifts" }] }`. Standard names: `browser-control`, `disclosures`, `links`, `mediated-sign-in`, `operations`, `ucp`. Browser Control v1 and Operations v3 with an endpoint require browser join. Omit the Operations endpoint for API-only use. Only supply public JSON data.
- `supported_versions` maps other protocol versions to HTTPS discovery documents on the same host. Use one effective serving host and separate paths for these documents.

## Development

Use Node 24 and run `npm ci --ignore-scripts && npm run typecheck && npm test` in the standalone repository. The tests open ephemeral loopback servers. CI tests both Express majors, checks the packed tarball with publint and Are the Types Wrong, and installs that same tarball on Node 18.17, 19.8 and 24 before release. Configure npm trusted publishing for `release.yml` and the protected `npm` environment. Tags must match the package version; prereleases go to `next`, stable releases to `latest`.

[MIT license](LICENSE)
