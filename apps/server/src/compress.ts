/** Response compression like Starlette's `GZipMiddleware(minimum_size=1000)`, plus brotli. */

import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

import type { MiddlewareHandler } from "hono";

const MINIMUM_SIZE = 1000;
const BROTLI_QUALITY = 4;
const COMPRESSIBLE =
  /^(?:text\/(?!event-stream)|application\/(?:json|javascript|x-javascript|xml|manifest\+json)|image\/svg\+xml|[^;]*\+(?:json|xml))/i;

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);

/** The best supported coding the client accepts, honouring `q=0`. */
function chooseEncoding(header: string | undefined): "br" | "gzip" | null {
  if (header === undefined) return null;
  const accepted = new Set<string>();
  for (const part of header.split(",")) {
    const [name = "", ...params] = part.trim().toLowerCase().split(";");
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    if (q !== undefined && Number(q.slice(2)) === 0) continue;
    accepted.add(name.trim());
  }
  if (accepted.has("br")) return "br";
  if (accepted.has("gzip")) return "gzip";
  return null;
}

export const compress: MiddlewareHandler = async (c, next) => {
  await next();
  const encoding = chooseEncoding(c.req.header("Accept-Encoding"));
  const res = c.res;
  const type = res.headers.get("Content-Type") ?? "";
  if (
    encoding === null ||
    c.req.method === "HEAD" ||
    res.body === null ||
    res.headers.has("Content-Encoding") ||
    res.status === 204 ||
    res.status === 304 ||
    !COMPRESSIBLE.test(type)
  ) {
    return;
  }
  const body = Buffer.from(await res.arrayBuffer());
  const out =
    body.length < MINIMUM_SIZE
      ? body
      : encoding === "br"
        ? await brotliAsync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY } })
        : await gzipAsync(body);
  c.res = new Response(out, { status: res.status, statusText: res.statusText, headers: res.headers });
  c.res.headers.delete("Content-Length");
  c.res.headers.append("Vary", "Accept-Encoding");
  if (body.length >= MINIMUM_SIZE) c.res.headers.set("Content-Encoding", encoding);
};
