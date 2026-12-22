import assert from "node:assert/strict";
import { test } from "node:test";
import { poppy, type PoppyOptions } from "express-poppy";

const organization = { name: "Example", domain: "example.test" };
const endpoint = "https://example.test/api";
const issuer = "https://auth.example.test";

for (const host of [
  "999.999.999.999",
  "0177.0.0.1",
  "0.0.0.0",
  "127.1",
  "0x7f.0.0.1",
  "example.test:8443:443",
  "example.test:443",
  "example.test:0",
  "example.test:65536",
  "example.test:",
  "*.example.test",
  "example.test.",
  "example..test",
  "example.test/abc",
  "abc.localhost",
  "a".repeat(63) + ("." + "b".repeat(63)).repeat(3),
]) {
  test("rejects invalid authority " + host, () => {
    assert.throws(
      () => poppy({ organization: { ...organization, domain: host } }),
      /organization.domain/,
    );
    assert.throws(() => poppy({ organization, hosts: [host] }), /hosts/);
  });
}

for (const url of [
  "http://example.test",
  "https://user:pass@example.test",
  "https://example.test:443",
  "https://127.1",
  "https://example.test/invalid%zz",
  "https://example.test/%2e%2e/issuer",
  "https://example.test/a b",
  endpoint + "#fragment",
  endpoint + "/a<b>",
]) {
  test("rejects invalid endpoint " + url, () => {
    assert.throws(() => poppy({ organization, oauth: { issuer: url } }), /oauth.issuer/);
    assert.throws(
      () => poppy({ organization, apis: [{ type: "mcp", url, description: "Search" }] }),
      /apis.0.url/,
    );
  });
}

const signedIn = {
  protocols: [{ type: "poppy", endpoint, description: "Help", access: "signed_in" }],
};
const invalid: [string, unknown][] = [
  ["protocol_version", { protocol_version: "0.9" }],
  ["poppy.host", { host: "example.test" }],
  ["hosts", { hosts: [] }],
  ["hosts", { hosts: Array(1) }],
  ["oauth.issuer", { oauth: { issuer: issuer + "?tenant=one" } }],
  [
    "oauth.scopes_supported",
    { manageOAuthRoute: false, oauth: { issuer, scopes_supported: ["read"] } },
  ],
  ["oauth.scopes_supported.0", { oauth: { issuer, scopes_supported: ["two scopes"] } }],
  [
    "oauth.scope_hints.read.personal_data",
    { oauth: { issuer, scope_hints: { read: { changes: "none" } } } },
  ],
  ["web.disabled", { web: { disabled: true, browser_session_endpoint: endpoint } }],
  ["web.unscoped", { web: { unscoped: true } }],
  ["web.disabled", { web: { disabled: true } }],
  ["tasks.endpoint", { tasks: { endpoint: "/relative" } }],
  ["agent.protocols", { agent: { protocols: [] } }],
  ["agent.protocols.0.access", { agent: signedIn }],
  ["agent.protocols.0.access", { agent: signedIn, oauth: { issuer, disabled: true } }],
  ["supported_versions.1.1", { supported_versions: { "1.1": issuer } }],
  ["extensions.custom", { extensions: { custom: [{ version: "1" }] } }],
  [
    "extensions.example.test/test.0.endpoint",
    {
      extensions: { "example.test/test": [{ version: "1", endpoint: "http://example.test" }] },
    },
  ],
  ["extensions.mediated-sign-in", { extensions: { "mediated-sign-in": [{ version: "1" }] } }],
  [
    "extensions.mediated-sign-in.0.fields.0.name",
    {
      oauth: { issuer },
      extensions: {
        "mediated-sign-in": [
          {
            version: "1",
            fields: [{ name: "client_secret", label: "Token", secret: true }],
            scopes: ["a"],
          },
        ],
      },
    },
  ],
  [
    "extensions.mediated-sign-in.0.fields",
    { oauth: { issuer }, extensions: { "mediated-sign-in": [{ version: "1" }] } },
  ],
  ["extensions.example.test/荷物", { extensions: { "example.test/荷物": [{ version: "1" }] } }],
  ["web.browser_session_endpoint", { web: { browser_session_endpoint: endpoint + "/" } }],
  [
    "agent.protocols.0.description",
    { agent: { protocols: [{ type: "poppy", endpoint, description: " " }] } },
  ],
  [
    "agent.protocols.0.endpoint",
    {
      agent: {
        protocols: [{ type: "poppy", endpoint: "http://example.test", description: "Help" }],
      },
    },
  ],
  [
    "agent.protocols.0.access",
    { agent: { protocols: [{ type: "other", endpoint, description: "Help", access: "session" }] } },
  ],
];
for (const [path, values] of invalid) {
  test("rejects invalid " + path + " at registration", () => {
    assert.throws(
      () => poppy({ organization, ...(values as Partial<PoppyOptions>) }),
      (error: Error) => error.message.startsWith("[express-poppy] " + path + ":"),
    );
  });
}

test("agent-only discovery works without an API or issuer", () => {
  poppy({
    organization,
    web: { disabled: true },
    agent: { protocols: [{ type: "poppy", description: "Help", endpoint }] },
  });
});

test("a same-host version URL may have a query and no explicit path", () => {
  poppy({ organization, supported_versions: { "1.1": "https://example.test?v=1.1" } });
});

test("operations v3 works for MCP without browser approval; browser extensions require join", () => {
  poppy({
    organization,
    web: { disabled: true },
    apis: [{ type: "mcp", url: endpoint, description: "Help" }],
    extensions: { operations: [{ version: "3" }] },
  });
  for (const extensions of [
    { operations: [{ version: "3", endpoint }] },
    { "browser-control": [{ version: "1" }] },
  ]) {
    assert.throws(() => poppy({ organization, extensions }), /browser_session_endpoint/);
    poppy({ organization, extensions, web: { browser_session_endpoint: endpoint } });
  }
});

test("optional fields allow explicit undefined", () => {
  poppy({
    organization,
    protocol_version: undefined,
    supported_versions: undefined,
    agent: undefined,
    tasks: undefined,
    extensions: undefined,
  });
  poppy({
    organization,
    agent: { protocols: [{ type: "poppy", endpoint, description: "Help", access: undefined }] },
    extensions: { links: [{ version: "1", endpoint: undefined }] },
  });
});

test("rejects non-JSON extension data with paths instead of invoking serialization hooks", () => {
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  for (const extra of [Infinity, NaN, 1n, new Date(), { toJSON: () => "oops" }, cycle, Array(2)]) {
    assert.throws(
      () =>
        poppy({ organization, extensions: { links: [{ version: "1", extra: extra as never }] } }),
      /extensions\.links\.0\.extra/,
    );
  }
});

test("mediated fields require unique OAuth parameter names, labels, and secret flags", () => {
  const pin = { name: "pin", label: "PIN", secret: true };
  for (const [entries, field] of [
    [[pin, pin], "1.name"],
    [[{ ...pin, name: "sign in" }], "0.name"],
    [[{ ...pin, name: " pin" }], "0.name"],
    [[{ ...pin, label: " " }], "0.label"],
    [[{ ...pin, secret: "yes" }], "0.secret"],
  ] as const) {
    assert.throws(
      () =>
        poppy({
          organization,
          oauth: { issuer },
          extensions: { "mediated-sign-in": [{ version: "1", fields: entries, scopes: ["read"] }] },
        }),
      (error: Error) => error.message.includes("extensions.mediated-sign-in.0.fields." + field),
    );
  }
});

for (const path of ["/.well-known/poppy.json", "/.well-known/oauth-protected-resource?v=2"]) {
  test("version documents cannot point back to " + path, () => {
    assert.throws(
      () => poppy({ organization, supported_versions: { "1.1": "https://example.test" + path } }),
      /supported_versions\.1\.1/,
    );
  });
}
