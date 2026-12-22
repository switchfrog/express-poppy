import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
import express from "express";
import { poppy } from "express-poppy";

const require = createRequire(process.cwd() + "/package.json");
for (const factory of [poppy, require("express-poppy").poppy]) {
  const app = express();
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    const domain = "127.0.0.1:" + address.port;
    const organization = { name: "Example", domain };
    const issuer = "https://auth.example.com";
    app.use(factory({ organization, oauth: { issuer } }));
    const response = await fetch("http://" + domain + "/.well-known/poppy.json");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      protocol_version: "1.0",
      organization,
      auth: { issuer },
      web: {},
    });
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
