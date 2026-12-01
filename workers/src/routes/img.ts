import { Hono, type Context } from "hono";
import type { Env, AppVariables } from "../env";
import { getVisiblePhoto } from "../lib/db";
import type { PhotoKind } from "@loft/shared";

const r = new Hono<{ Bindings: Env; Variables: AppVariables }>();

const CACHE_HEADERS = {
  "Cache-Control": "public, max-age=31536000, immutable",
};

type Ctx = Context<{ Bindings: Env; Variables: AppVariables }, "/:id">;

async function serve(c: Ctx, kind: PhotoKind): Promise<Response> {
  const id = c.req.param("id");
  const me = c.get("user");

  // The visibility check MUST stay above cache.match: the cache key is the URL
  // alone, so a hit served before authorizing would hand the partner's bytes to
  // anyone who knows the id. Because the check runs first, the owner does not
  // need to be part of the cache key — the cache stays shared and hit rates are
  // unchanged.
  const photo = await getVisiblePhoto(c.env.DB, id, me.id);
  if (!photo) return c.json({ error: "not_found" }, 404);

  const key = kind === "thumb" ? photo.thumb_key : kind === "preview" ? photo.preview_key : photo.r2_key;

  // Byte ranges, for video. Safari will not play a <video> whose server
  // answers a Range request with a plain 200 — it opens with `bytes=0-1` and
  // needs a 206 back — and every browser needs ranges to seek or to reach an
  // iPhone .mov's index at the end of the file. Served straight from R2,
  // bypassing the edge cache, whose key is the URL and knows nothing of ranges.
  const rangeHeader = c.req.header("Range");
  if (kind === "orig" && rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader.trim())) {
    let part: R2ObjectBody | null;
    try {
      part = await c.env.BUCKET.get(key, { range: c.req.raw.headers });
    } catch {
      // Unsatisfiable (e.g. starts past the end).
      const head = await c.env.BUCKET.head(key);
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${head?.size ?? 0}`, "Accept-Ranges": "bytes" },
      });
    }
    if (!part) return c.json({ error: "blob_missing" }, 404);
    const size = part.size;
    const askedStart = /^bytes=(\d+)-/.exec(rangeHeader.trim())?.[1];
    if (askedStart !== undefined && Number(askedStart) >= size) {
      part.body.cancel().catch(() => {});
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${size}`, "Accept-Ranges": "bytes" },
      });
    }
    const r = part.range as { offset?: number; length?: number; suffix?: number } | undefined;
    let start = 0;
    let end = size - 1;
    if (r && r.suffix !== undefined) {
      start = Math.max(0, size - r.suffix);
    } else if (r) {
      start = r.offset ?? 0;
      if (r.length !== undefined) end = Math.min(size - 1, start + r.length - 1);
    }
    const headers = new Headers(CACHE_HEADERS);
    headers.set("Content-Type", part.httpMetadata?.contentType ?? photo.mime ?? "application/octet-stream");
    headers.set("Accept-Ranges", "bytes");
    headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
    headers.set("Content-Length", String(end - start + 1));
    return new Response(part.body, { status: 206, headers });
  }

  const cacheKey = new Request(new URL(c.req.url).toString(), { method: "GET" });
  const cache = caches.default;

  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  const object = await c.env.BUCKET.get(key);
  if (!object) return c.json({ error: "blob_missing" }, 404);

  const headers = new Headers(CACHE_HEADERS);
  headers.set("Content-Type", object.httpMetadata?.contentType ?? "application/octet-stream");
  headers.set("Content-Length", String(object.size));
  // Tells the browser it may come back for byte ranges (video seeking).
  if (kind === "orig") headers.set("Accept-Ranges", "bytes");
  const resp = new Response(object.body, { headers });
  c.executionCtx.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
}

r.get("/thumb/:id", (c) => serve(c, "thumb"));
r.get("/preview/:id", (c) => serve(c, "preview"));
r.get("/orig/:id", (c) => serve(c, "orig"));

export default r;
