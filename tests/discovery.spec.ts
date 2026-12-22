import { strict as assert } from "node:assert";
import { once } from "node:events";
import { request, type IncomingHttpHeaders } from "node:http";
import { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { gunzipSync } from "node:zlib";
import compression from "compression";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { poppy, type PoppyOptions } from "express-poppy";

const require = createRequire(import.meta.url);
const organization = { name: "Example", domain: "example.test" };
const discovery = "/.well-known/poppy.json";
const metadata = "/.well-known/oauth-protected-resource";
const issuer = "https://auth.example.test";
const guest = { protocol_version: "1.0", organization, web: {} };

async function serve(t: TestContext, options: Partial<PoppyOptions> = {}) {
  const app = express();
  app.set("trust proxy", true);
  app.set("json replacer", () => "app-only");
  app.use(helmet());
  app.use(cors({ origin: true, preflightContinue: true }));
  app.use(compression({ threshold: 0 }));
  app.use((req, res, next) => {
    if (req.headers["x-adapter"] === "serverless") req.rawHeaders = [];
    res.set("CDN-Cache-Control", "public, max-age=86400");
    res.set("Cloudflare-CDN-Cache-Control", "public");
    res.set("Surrogate-Control", "max-age=86400");
    next();
  });
  app.use(poppy({ organization, ...options }));
  app.get(
    require("express/package.json").version.startsWith("4.") ? "*" : "/{*splat}",
    (_req, res) => {
      res.send("<html>SPA</html>");
    },
  );
  const server = app.listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const { port } = address;
  return (path: string, method = "GET", headers: IncomingHttpHeaders | string[] = {}) =>
    new Promise<{ status: number | undefined; headers: IncomingHttpHeaders; bytes: Buffer }>(
      (resolve, reject) => {
        const req = request(
          {
            hostname: "127.0.0.1",
            port,
            path,
            method,
            headers: Array.isArray(headers)
              ? headers
              : { host: organization.domain, origin: "https://reader.test", ...headers },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk) => chunks.push(chunk));
            res.on("end", () =>
              resolve({
                status: res.statusCode,
                headers: res.headers,
                bytes: Buffer.concat(chunks),
              }),
            );
            res.on("error", reject);
          },
        );
        req.on("error", reject);
        req.end();
      },
    );
}

test("CommonJS and ESM expose the same factory", () => {
  assert.equal(typeof require("express-poppy").poppy({ organization }), "function");
  assert.equal(require("express-poppy/package.json").name, "express-poppy");
});

test("guest web precedes SPA; unrelated paths retain app behavior", async (t) => {
  const send = await serve(t, { manageOAuthRoute: true });
  const response = await send(discovery);
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.bytes.toString()), guest);
  for (const path of ["/", "/cart", "/.well-known/other", "/prefix" + discovery, discovery + "/"]) {
    assert.equal((await send(path)).bytes.toString(), "<html>SPA</html>");
  }
  for (const path of [metadata, discovery + "?preview"]) {
    for (const method of ["GET", "HEAD"]) {
      const denied = await send(path, method);
      assert.equal(denied.status, 404);
      assert.equal(denied.headers["cache-control"], "no-store");
      assert.equal(denied.headers["content-type"], "application/json; charset=utf-8");
      assert.equal(denied.bytes.toString(), method === "GET" ? '{"statusCode":404}' : "");
    }
  }
});

test("gzip GET and bodyless HEAD keep discovery, security and CORS headers", async (t) => {
  const send = await serve(t, { oauth: { issuer, scopes_supported: [] } });
  for (const path of [discovery, metadata]) {
    const get = await send(path);
    const head = await send(path, "HEAD");
    const gzip = { "accept-encoding": "gzip" };
    const encoded = await send(path, "GET", gzip);
    const encodedHead = await send(path, "HEAD", gzip);
    for (const { headers, status } of [get, head, encoded, encodedHead]) {
      assert.equal(status, 200);
      assert.equal(headers["content-type"], "application/json; charset=utf-8");
      assert.equal(headers["cache-control"], "public, max-age=300");
      assert.equal(headers["access-control-allow-origin"], "https://reader.test");
      assert.equal(headers["x-frame-options"], "SAMEORIGIN");
      assert.equal(headers["x-content-type-options"], "nosniff");
      assert.deepEqual(
        new Set(headers.vary?.split(/, */)),
        new Set(["Origin", "Host", "Accept-Encoding"]),
      );
    }
    assert.equal(head.bytes.length, 0);
    assert.equal(head.headers["content-length"], String(get.bytes.length));
    assert.equal(encoded.headers["content-encoding"], "gzip");
    assert.deepEqual(gunzipSync(encoded.bytes), get.bytes);
    assert.equal(encodedHead.bytes.length, 0);
    assert.equal(encodedHead.headers["content-length"], undefined);
    if (path === metadata)
      assert.deepEqual(JSON.parse(get.bytes.toString()), {
        resource: "https://example.test",
        authorization_servers: [issuer],
      });
  }
});

test("only listed authorities speak for the Company, even behind trusted proxies", async (t) => {
  const send = await serve(t, {
    hosts: ["example.test", "SHOP.example.test:8443"],
    oauth: { issuer, disabled: true },
  });
  const proxy = { "x-forwarded-host": "example.test", forwarded: "host=example.test" };
  for (const path of [discovery, metadata]) {
    for (const host of [
      "preview.test",
      "shop.example.test",
      "example.test:443:443",
      "shop.example.test:8443:443",
      "example.test:80",
    ]) {
      const denied = await send(path, "GET", { ...proxy, host });
      assert.equal(denied.status, 404);
      assert.equal(denied.headers["cache-control"], "no-store");
      assert.deepEqual(JSON.parse(denied.bytes.toString()), { statusCode: 404 });
    }
    for (const method of ["OPTIONS", "POST", "PUT", "DELETE"]) {
      const result = await send(path, method);
      assert.equal(result.status, 405);
      assert.equal(result.headers.allow, "GET, HEAD");
      assert.equal(result.headers["cache-control"], "no-store");
    }
  }
  for (const host of ["EXAMPLE.test:443", "Shop.Example.test:8443"]) {
    const domain = host.toLowerCase().replace(/:443$/, "");
    const get = await send(discovery, "GET", { host, "x-forwarded-host": "evil.test" });
    assert.deepEqual(JSON.parse(get.bytes.toString()), {
      ...guest,
      organization: { ...organization, domain },
      auth: { issuer, disabled: true },
    });
    const resource = await send(metadata, "GET", { host });
    assert.deepEqual(JSON.parse(resource.bytes.toString()), {
      resource: "https://" + domain,
      authorization_servers: [issuer],
    });
  }
});

test("app-owned metadata falls through", async (t) => {
  const send = await serve(t, { manageOAuthRoute: false, oauth: { issuer } });
  assert.equal((await send(metadata)).bytes.toString(), "<html>SPA</html>");
});

test("registration snapshots the environment and fails closed on bad overrides", async (t) => {
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  for (const overrides of [
    { POPPY_ENABLED: "false" },
    { POPPY_ENABLED: "maybe" },
    { POPPY_HOSTS: "[" },
    { POPPY_HOSTS: "[]" },
    { POPPY_HOSTS: '["example.test","*"]' },
  ]) {
    process.env = { ...env, ...overrides };
    const send = await serve(t);
    assert.equal((await send(discovery)).status, 404);
  }
  process.env = { ...env, POPPY_ENABLED: "true", POPPY_HOSTS: '["other.test"]' };
  const send = await serve(t, { enabled: false });
  process.env = env;
  assert.equal((await send(discovery)).status, 404);
  assert.equal((await send(discovery, "GET", { host: "other.test" })).status, 200);
});

test("publishes declared channels and separates scopes from protected resource metadata", async (t) => {
  const endpoint = "https://example.test/join";
  const auth = {
    issuer,
    scopes: { view: "View orders" },
    scope_hints: { view: { changes: "none", personal_data: true } },
  } as const;
  const declarations = {
    web: { browser_session_endpoint: endpoint, unscoped: true },
    apis: [
      { type: "mcp", url: endpoint, description: "Search" },
      { type: "openapi", url: endpoint, description: "Catalog" },
    ],
    agent: { protocols: [{ type: "poppy", endpoint, description: "Help", access: "signed_in" }] },
    tasks: { endpoint },
    supported_versions: { "1.1": "https://example.test/next" },
    extensions: {
      "example.test/gift": [{ version: "1", endpoint, flags: [true] }],
      "mediated-sign-in": [
        { version: "1", fields: [{ name: "pin", label: "PIN", secret: true }], scopes: ["view"] },
      ],
    },
  } as const;
  const send = await serve(t, {
    ...declarations,
    oauth: { ...auth, scopes_supported: ["view", "view"] },
  });
  const json = await send(discovery);
  assert.deepEqual(JSON.parse(json.bytes.toString()), { ...guest, ...declarations, auth });
  const resource = await send(metadata);
  assert.deepEqual(JSON.parse(resource.bytes.toString()), {
    resource: "https://example.test",
    authorization_servers: [issuer],
    scopes_supported: ["view"],
  });
});

test("guest discovery leaves app metadata alone by default, even when disabled", async (t) => {
  for (const enabled of [true, false]) {
    const send = await serve(t, { enabled });
    assert.equal((await send(metadata)).bytes.toString(), "<html>SPA</html>");
    assert.notEqual((await send(metadata, "OPTIONS")).status, 405);
  }
});

test("serverless adapters can omit raw headers, not duplicate Host on sockets", async (t) => {
  const send = await serve(t, { oauth: { issuer } });
  for (const path of [discovery, metadata]) {
    assert.equal((await send(path, "GET", { "x-adapter": "serverless" })).status, 200);
    assert.equal(
      (await send(path, "GET", ["Host", organization.domain, "Host", "other.test"])).status,
      404,
    );
  }
});

test("absolute targets must agree with the public Host and retain the exact path", async (t) => {
  const send = await serve(t, { oauth: { issuer }, hosts: [organization.domain, "other.test"] });
  for (const path of [discovery, metadata]) {
    const response = await send("https://Example.test:443" + path);
    assert.equal(response.status, 200);
    assert.equal(response.headers["content-type"], "application/json; charset=utf-8");
    assert.equal((await send("https://other.test" + path)).status, 404);
    assert.equal((await send("https://example.test" + path + "?x")).status, 404);
    assert.equal((await send("https://example.test" + path, "POST")).status, 405);
  }
});

test("honors wildcard preconditions and clears inherited CDN policies on errors", async (t) => {
  const send = await serve(t, { oauth: { issuer } });
  for (const path of [discovery, metadata]) {
    for (const method of ["GET", "HEAD"]) {
      const cached = await send(path, method, { "if-none-match": "*" });
      assert.equal(cached.status, 304);
      assert.equal(cached.bytes.length, 0);
      assert.match(cached.headers.vary ?? "", /Host/);
      assert.equal(cached.headers["cache-control"], "public, max-age=300");
      assert.equal((await send(path, method, { "if-match": "*" })).status, 200);
      const missing = await send(path, method, { "if-match": '"missing"', "if-none-match": "*" });
      assert.equal(missing.status, 412);
      assert.equal(missing.headers["cache-control"], "no-store");
    }
    const denied = await send(path, "GET", { host: "other.test", "if-none-match": "*" });
    assert.equal(denied.status, 404);
    for (const response of [denied, await send(path, "POST")]) {
      for (const name of ["cdn-cache-control", "cloudflare-cdn-cache-control", "surrogate-control"])
        assert.equal(response.headers[name], undefined);
    }
  }
});

test("publishes only parsed data, including non-enumerable endpoints", async (t) => {
  const endpoint = "https://example.test/help";
  const tasks = Object.defineProperty({ endpoint }, "endpoint", { enumerable: false });
  const send = await serve(t, {
    tasks,
    agent: { protocols: [{ type: " poppy ", description: " Help ", endpoint }] },
  });
  const doc = JSON.parse((await send(discovery)).bytes.toString());
  assert.deepEqual(doc.tasks, { endpoint });
  assert.deepEqual(doc.agent.protocols, [{ type: "poppy", description: "Help", endpoint }]);
});

test("version links use the effective host override", async (t) => {
  const saved = process.env;
  t.after(() => {
    process.env = saved;
  });
  process.env = { ...saved, POPPY_HOSTS: '["shop.test"]' };
  const send = await serve(t, { supported_versions: { "1.1": "https://shop.test/next" } });
  assert.equal((await send(discovery, "GET", { host: "shop.test" })).status, 200);
});
