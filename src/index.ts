import { Buffer } from "node:buffer";
import type { RequestHandler } from "express";
import { parseOptions, discoveryPath, metadataPath, type PoppyOptions } from "./options.js";

export type { Api, Extension, OAuth, PoppyOptions, Protocol, ScopeHint } from "./options.js";

const notFound = Buffer.from('{"statusCode":404}');
const methodNotAllowed = Buffer.from('{"statusCode":405}');
const preconditionFailed = Buffer.from('{"statusCode":412}');

/** Mount at the application root before sessions, cookies, authentication and SPA fallbacks. */
export function poppy(options: PoppyOptions): RequestHandler {
  const { documents, manageOAuthRoute } = parseOptions(options, process.env);

  return function poppyMiddleware(req, res, next) {
    const target = req.originalUrl;
    // URL would normalize dot segments and default ports before we compare the raw request-target.
    const absolute = target.startsWith("/") ? null : /^https?:\/\/([^/?#]*)(\/.*)$/i.exec(target);
    const raw = absolute?.[2] ?? target;
    if (!raw.startsWith("/.well-known/")) return next();
    const path = raw.split("?", 1)[0];
    const metadata = manageOAuthRoute && path === metadataPath;
    if (!metadata && path !== discoveryPath) return next();

    // Node collapses duplicate Host fields, but serverless adapters may not populate rawHeaders.
    const hosts = req.rawHeaders?.length ? req.headersDistinct?.host : undefined;
    const host = hosts ? (hosts.length === 1 ? hosts[0] : undefined) : req.headers.host;
    let docs =
      typeof host === "string" && path === raw ? documents.get(host.toLowerCase()) : undefined;
    if (absolute && documents.get(absolute[1].toLowerCase()) !== docs) docs = undefined;
    const head = req.method === "HEAD";
    let body = metadata ? docs?.metadata : docs?.discovery;
    if (docs && !head && req.method !== "GET") {
      res.status(405).set("Allow", "GET, HEAD");
      body = methodNotAllowed;
    } else if (!body) {
      res.status(404);
      body = notFound;
    } else if (req.headers["if-match"] !== undefined && req.headers["if-match"] !== "*") {
      res.status(412);
      body = preconditionFailed;
    } else {
      res.status(200).vary("Host");
      res.set("Cache-Control", "public, max-age=300");
      if (req.headers["if-none-match"] === "*") {
        res.status(304).end();
        return;
      }
    }
    if (res.statusCode >= 400) {
      res.set("Cache-Control", "no-store");
      res.removeHeader("CDN-Cache-Control");
      res.removeHeader("Cloudflare-CDN-Cache-Control");
      res.removeHeader("Surrogate-Control");
    }
    res.set("Content-Type", "application/json; charset=utf-8");
    res.set("X-Content-Type-Options", "nosniff");
    // compression skips HEAD, so an identity length could misrepresent a compressed GET.
    if (!head || !req.headers["accept-encoding"]) res.set("Content-Length", String(body.length));
    res.end(head ? undefined : body);
  };
}
