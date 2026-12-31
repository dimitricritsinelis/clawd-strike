import type { PlayEnv } from "./config.js";
import { responseHeaders } from "./headers.js";

// Normalize one media seek against the packaged length, without an extra R2
// head request. Ignore unsupported range units and multipart requests.
function byteRange(header: string, size: number) {
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!parts || (!parts[1] && !parts[2])) return;
  const offset = parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]));
  const end = parts[1] && parts[2] ? Math.min(size - 1, Number(parts[2])) : size - 1;
  return offset > end ? null : { offset, length: end - offset + 1 };
}

export async function serveDemo(
  request: Request, media: NonNullable<PlayEnv["DEMO_MEDIA"]>,
  { key, size }: NonNullable<PlayEnv["DEMOS"]>[string], revision: string,
) {
  const headers = new Headers(responseHeaders(revision));
  headers.set("Cache-Control", "no-store");
  if (request.method !== "GET" && request.method !== "HEAD") {
    headers.set("Allow", "GET, HEAD");
    return new Response(null, { status: 405, headers });
  }

  // A stale If-Range must never splice bytes from two different releases.
  const etag = '"' + key + '"';
  const validator = request.headers.get("If-Range");
  const range = request.method === "GET" && (!validator || validator === etag)
    ? byteRange(request.headers.get("Range") ?? "", size) : undefined;
  headers.set("Accept-Ranges", "bytes");
  if (range === null) {
    headers.set("Content-Range", "bytes */" + size);
    return new Response(null, { status: 416, headers });
  }

  const body = request.method === "GET" ? await media.get(key, range ? { range } : {}) : null;
  const object = request.method === "HEAD" ? await media.head(key) : body;
  if (!object) return new Response(null, { status: 404, headers });
  if (object.size !== size) {
    await body?.body.cancel();
    return new Response(null, { status: 503, headers });
  }
  headers.set("Content-Type", "video/mp4");
  headers.set("ETag", etag);
  headers.set("Cache-Control", "public, max-age=3600, no-transform");
  headers.set("Content-Length", String(range?.length ?? size));
  if (range) headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`);
  return new Response(body?.body ?? null, { status: range ? 206 : 200, headers });
}
