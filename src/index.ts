import { Buffer } from "node:buffer";
import type { RequestHandler } from "express";
import { discoveryPath, metadataPath, staleHeaders } from "poppy-core";
import { configure, type PoppyOptions } from "./options.js";

export type { Api, Extension, OAuth, PoppyOptions, Protocol, ScopeHint } from "./options.js";

/** Mount at the application root before sessions, cookies, authentication and SPA fallbacks. */
export function poppy(options: PoppyOptions): RequestHandler {
  const { respond } = configure(options, process.env);
  return function poppyMiddleware(req, res, next) {
    const target = req.originalUrl;
    // URL normalizes dot segments and default ports before we can compare the raw request-target.
    const absolute = target.startsWith("/") ? null : /^https?:\/\/([^/?#]*)(\/.*)$/i.exec(target);
    const raw = absolute?.[2] ?? target;
    if (!raw.startsWith("/.well-known/")) return next();
    const path = raw.split("?", 1)[0];
    if (path !== discoveryPath && path !== metadataPath) return next();
    // Node joins duplicate Host fields; serverless adapters may not populate rawHeaders.
    const hosts = req.rawHeaders?.length ? req.headersDistinct?.host : undefined;
    const head = req.method === "HEAD";
    const result = respond({
      path,
      host: path === raw ? (hosts ?? req.headers.host) : undefined,
      authority: absolute?.[1],
      // Use GET to compute the uncompressed representation length for HEAD.
      method: head ? "GET" : req.method,
      ifMatch: req.headers["if-match"],
      ifNoneMatch: req.headers["if-none-match"],
    });
    if (!result) return next();
    const { status, headers } = result;
    for (const name of staleHeaders) res.removeHeader(name);
    res.status(status).vary("Host");
    delete headers.Vary;
    if (status < 400) headers["Cache-Control"] = "public, max-age=300";
    res.set(headers);
    const body = status >= 400 ? JSON.stringify({ statusCode: status }) : result.body;
    // Compression skips HEAD, so an identity length could misrepresent a compressed GET.
    if (body && (!head || !req.headers["accept-encoding"]))
      res.set("Content-Length", String(Buffer.byteLength(body)));
    res.end(head ? undefined : body);
  };
}
