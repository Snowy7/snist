import type { MediaAsset, MediaKind, UploadMediaResponse } from "@snist/contracts";
import { Hono } from "hono";
import { requirePrincipal } from "./auth";
import type { MediaAssetRow } from "./db";
import { AppError, assertSameOrigin, bytesToHex, nowIso, randomToken, sha256 } from "./lib";

type HonoEnv = { Bindings: Env };

type DetectedMedia = {
  contentType: string;
  extension: string;
  kind: MediaKind;
  validExtensions: readonly string[];
};

const mediaIdPattern = /^[A-Za-z0-9_-]{20,24}$/u;

export const mediaRoutes = new Hono<HonoEnv>();

mediaRoutes.get("/media", async (c) => {
  const principal = await requirePrincipal(c.req.raw, c.env);
  const result = await c.env.DB.prepare(
    `SELECT id, account_id, object_key, file_name, content_type, kind, byte_size, content_sha256, created_at
     FROM media_assets
     WHERE account_id = ?
     ORDER BY created_at DESC`,
  ).bind(principal.accountId).all<MediaAssetRow>();

  return c.json(result.results.map((row) => mediaAssetFromRow(c.env, row)));
});

mediaRoutes.post("/media", async (c) => {
  const principal = await requirePrincipal(c.req.raw, c.env);
  const rateLimit = await c.env.UPLOAD_RATE_LIMITER.limit({ key: `${principal.accountId}:media` });
  if (!rateLimit.success) {
    throw new AppError(429, "rate_limited", "This account is uploading too quickly. Try again shortly.");
  }

  const maxBytes = Number.parseInt(c.env.MAX_MEDIA_BYTES, 10);
  const bytes = await readBoundedBody(c.req.raw, maxBytes);
  const detected = detectMedia(bytes);
  if (!detected) {
    throw new AppError(415, "unsupported_media", "Upload a PNG, JPEG, GIF, WebP, MP4, MOV, or WebM file.");
  }

  const suppliedType = c.req.header("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (suppliedType !== detected.contentType) {
    throw new AppError(415, "media_type_mismatch", `The file contents do not match ${suppliedType ?? "the supplied media type"}.`);
  }

  const fileName = mediaFileName(c.req.header("x-snist-filename"), detected);
  const id = randomToken(16);
  const objectKey = `media/${id}`;
  const createdAt = nowIso();
  const digest = await sha256(toArrayBuffer(bytes));
  const contentSha256 = bytesToHex(digest);

  await c.env.MEDIA.put(objectKey, bytes, {
    httpMetadata: {
      contentDisposition: contentDisposition(fileName),
      contentType: detected.contentType,
    },
    customMetadata: { fileName, id, kind: detected.kind },
    sha256: digest,
  });

  try {
    const result = await c.env.DB.prepare(
      `INSERT INTO media_assets
        (id, account_id, object_key, file_name, content_type, kind, byte_size, content_sha256, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      principal.accountId,
      objectKey,
      fileName,
      detected.contentType,
      detected.kind,
      bytes.byteLength,
      contentSha256,
      createdAt,
    ).run();
    if (result.meta.changes !== 1) throw new Error("Media metadata was not inserted.");
  } catch (error) {
    await c.env.MEDIA.delete(objectKey);
    console.error(JSON.stringify({ message: "media metadata write failed", id, error: errorMessage(error) }));
    throw new AppError(409, "media_conflict", "The media upload could not be recorded. Retry it.");
  }

  return c.json<UploadMediaResponse>({
    asset: mediaAssetFromValues(c.env, {
      id,
      fileName,
      contentType: detected.contentType,
      kind: detected.kind,
      byteSize: bytes.byteLength,
      contentSha256,
      createdAt,
    }),
  }, 201);
});

mediaRoutes.delete("/media/:id", async (c) => {
  const principal = await requirePrincipal(c.req.raw, c.env);
  if (principal.method === "user") assertSameOrigin(c.req.raw, c.env);

  const row = await c.env.DB.prepare(
    "SELECT object_key FROM media_assets WHERE id = ? AND account_id = ?",
  ).bind(c.req.param("id"), principal.accountId).first<Pick<MediaAssetRow, "object_key">>();
  if (!row) throw new AppError(404, "media_not_found", "Media file not found.");

  const result = await c.env.DB.prepare(
    "DELETE FROM media_assets WHERE id = ? AND account_id = ?",
  ).bind(c.req.param("id"), principal.accountId).run();
  if (result.meta.changes !== 1) throw new AppError(404, "media_not_found", "Media file not found.");

  try {
    await c.env.MEDIA.delete(row.object_key);
  } catch (error) {
    console.error(JSON.stringify({
      message: "deleted media object cleanup failed",
      id: c.req.param("id"),
      objectKey: row.object_key,
      error: errorMessage(error),
    }));
  }

  return c.body(null, 204);
});

export async function serveMedia(request: Request, env: Env, pathname: string): Promise<Response> {
  const route = parseMediaPath(pathname);
  const row = await env.DB.prepare(
    `SELECT id, account_id, object_key, file_name, content_type, kind, byte_size, content_sha256, created_at
     FROM media_assets WHERE id = ?`,
  ).bind(route.id).first<MediaAssetRow>();
  if (!row) throw new AppError(404, "media_not_found", "This media file does not exist.");

  if (route.kind === "poster") {
    if (row.kind !== "video") throw new AppError(404, "not_found", "This media route does not exist.");
    return mediaPoster(request, row);
  }
  if (route.kind === "page") {
    if (row.kind === "image") return Response.redirect(rawMediaUrl(env, row.id, row.file_name), 302);
    return videoPage(request, env, row);
  }
  if (route.fileName !== row.file_name) {
    throw new AppError(404, "media_not_found", "This media file does not exist.");
  }
  return rawMedia(request, env, row);
}

export function isMediaHostname(hostname: string, env: Env): boolean {
  return hostname === new URL(env.MEDIA_ORIGIN).hostname;
}

function parseMediaPath(pathname: string):
  | { id: string; kind: "page" }
  | { id: string; kind: "poster" }
  | { fileName: string; id: string; kind: "raw" } {
  const match = /^\/([A-Za-z0-9_-]{20,24})(?:\/([^/]+))?\/?$/u.exec(pathname);
  if (!match?.[1] || !mediaIdPattern.test(match[1])) {
    throw new AppError(404, "not_found", "This media route does not exist.");
  }
  if (!match[2]) return { id: match[1], kind: "page" };
  if (match[2] === "poster.svg") return { id: match[1], kind: "poster" };
  try {
    return { id: match[1], kind: "raw", fileName: decodeURIComponent(match[2]) };
  } catch {
    throw new AppError(404, "not_found", "This media route does not exist.");
  }
}

async function rawMedia(request: Request, env: Env, row: MediaAssetRow): Promise<Response> {
  const headers = immutableMediaHeaders(row.content_sha256);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Disposition", contentDisposition(row.file_name));
  headers.set("Content-Type", row.content_type);

  if (request.headers.get("if-none-match") === headers.get("etag")) {
    return new Response(null, { status: 304, headers });
  }
  if (request.method === "HEAD") {
    headers.set("Content-Length", String(row.byte_size));
    return new Response(null, { headers });
  }

  const rangeRequested = request.headers.has("range");
  const object = await env.MEDIA.get(row.object_key, rangeRequested
    ? { range: request.headers }
    : undefined);
  if (!object) {
    console.error(JSON.stringify({ message: "media object missing", id: row.id, objectKey: row.object_key }));
    throw new AppError(500, "object_missing", "This media file is temporarily unavailable.");
  }

  const range = rangeRequested ? normalizedRange(object.range, row.byte_size) : null;
  if (range) {
    headers.set("Content-Length", String(range.length));
    headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${row.byte_size}`);
  } else {
    headers.set("Content-Length", String(row.byte_size));
  }
  return new Response(object.body, { status: range ? 206 : 200, headers });
}

function videoPage(request: Request, env: Env, row: MediaAssetRow): Response {
  const rawUrl = rawMediaUrl(env, row.id, row.file_name);
  const title = escapeHtml(row.file_name);
  const body = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title>
  <style>
    :root{color-scheme:dark;font-family:ui-sans-serif,system-ui,sans-serif}*{box-sizing:border-box}
    body{min-height:100vh;margin:0;display:grid;place-items:center;background:#171813;color:#f2f1e9}
    main{width:min(1120px,calc(100% - 32px));padding:24px}video{display:block;width:100%;max-height:80vh;background:#090a08;border:1px solid #373a2e;border-radius:12px}
    p{margin:14px 2px 0;color:#a7aa96;font:13px ui-monospace,SFMono-Regular,monospace;overflow-wrap:anywhere}
  </style>
</head>
<body><main><video controls preload="metadata" src="${escapeHtml(rawUrl)}"></video><p>${title}</p></main></body>
</html>`;
  const headers = mediaDocumentHeaders(row.content_sha256);
  headers.set("Content-Type", "text/html; charset=utf-8");
  if (request.method === "HEAD") return new Response(null, { headers });
  return new Response(body, { headers });
}

function mediaPoster(request: Request, row: MediaAssetRow): Response {
  const title = escapeXml(truncate(row.file_name, 64));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720" role="img" aria-label="Watch ${title}">
  <rect width="1280" height="720" fill="#171813"/><rect x="24" y="24" width="1232" height="672" rx="28" fill="#202119" stroke="#3b3e30" stroke-width="2"/>
  <circle cx="640" cy="320" r="82" fill="#c8f15a"/><path d="M620 274 692 320 620 366Z" fill="#171813"/>
  <text x="640" y="468" text-anchor="middle" fill="#f2f1e9" font-family="ui-monospace,monospace" font-size="30">${title}</text>
  <text x="640" y="522" text-anchor="middle" fill="#a7aa96" font-family="ui-monospace,monospace" font-size="22">Open video</text>
</svg>`;
  const headers = mediaDocumentHeaders(row.content_sha256);
  headers.set("Content-Type", "image/svg+xml; charset=utf-8");
  headers.set("Content-Length", String(new TextEncoder().encode(svg).byteLength));
  if (request.method === "HEAD") return new Response(null, { headers });
  return new Response(svg, { headers });
}

function mediaAssetFromValues(env: Env, value: {
  byteSize: number;
  contentSha256: string;
  contentType: string;
  createdAt: string;
  fileName: string;
  id: string;
  kind: MediaKind;
}): MediaAsset {
  const rawUrl = rawMediaUrl(env, value.id, value.fileName);
  const rootUrl = `${env.MEDIA_ORIGIN}/${value.id}`;
  return {
    ...value,
    publicUrl: value.kind === "image" ? rawUrl : rootUrl,
    rawUrl,
    posterUrl: value.kind === "video" ? `${rootUrl}/poster.svg` : null,
  };
}

function mediaAssetFromRow(env: Env, row: MediaAssetRow): MediaAsset {
  return mediaAssetFromValues(env, {
    byteSize: row.byte_size,
    contentSha256: row.content_sha256,
    contentType: row.content_type,
    createdAt: row.created_at,
    fileName: row.file_name,
    id: row.id,
    kind: row.kind,
  });
}

function rawMediaUrl(env: Env, id: string, fileName: string): string {
  return `${env.MEDIA_ORIGIN}/${id}/${encodeURIComponent(fileName)}`;
}

function immutableMediaHeaders(contentSha256: string): Headers {
  return new Headers({
    "Cache-Control": "public, max-age=31536000, immutable",
    "Cross-Origin-Resource-Policy": "cross-origin",
    ETag: `"${contentSha256}"`,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
}

function mediaDocumentHeaders(contentSha256: string): Headers {
  const headers = immutableMediaHeaders(contentSha256);
  headers.set("Content-Security-Policy", "default-src 'none'; base-uri 'none'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  headers.set("Permissions-Policy", "camera=(), geolocation=(), microphone=(), payment=(), usb=()");
  headers.set("X-Frame-Options", "DENY");
  return headers;
}

function normalizedRange(range: R2Range | undefined, totalSize: number): { length: number; offset: number } | null {
  if (!range) return null;
  if ("suffix" in range && typeof range.suffix === "number") {
    const length = Math.min(range.suffix, totalSize);
    return { offset: totalSize - length, length };
  }
  const offset = "offset" in range && typeof range.offset === "number" ? range.offset : 0;
  const length = "length" in range && typeof range.length === "number" ? range.length : totalSize - offset;
  return { offset, length };
}

function detectMedia(bytes: Uint8Array): DetectedMedia | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { contentType: "image/png", extension: "png", kind: "image", validExtensions: ["png"] };
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return { contentType: "image/jpeg", extension: "jpg", kind: "image", validExtensions: ["jpg", "jpeg"] };
  }
  if (ascii(bytes, 0, 6) === "GIF87a" || ascii(bytes, 0, 6) === "GIF89a") {
    return { contentType: "image/gif", extension: "gif", kind: "image", validExtensions: ["gif"] };
  }
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    return { contentType: "image/webp", extension: "webp", kind: "image", validExtensions: ["webp"] };
  }
  if (ascii(bytes, 4, 4) === "ftyp") {
    const quickTime = ascii(bytes, 8, 4) === "qt  ";
    return quickTime
      ? { contentType: "video/quicktime", extension: "mov", kind: "video", validExtensions: ["mov"] }
      : { contentType: "video/mp4", extension: "mp4", kind: "video", validExtensions: ["mp4", "m4v"] };
  }
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) {
    return { contentType: "video/webm", extension: "webm", kind: "video", validExtensions: ["webm"] };
  }
  return null;
}

function mediaFileName(encodedValue: string | undefined, detected: DetectedMedia): string {
  if (!encodedValue) return `upload.${detected.extension}`;
  let decoded: string;
  try {
    decoded = decodeURIComponent(encodedValue);
  } catch {
    throw new AppError(400, "invalid_filename", "The media filename is not valid.");
  }
  const baseName = decoded.replaceAll("\\", "/").split("/").at(-1)?.trim() ?? "";
  if (!baseName || baseName.length > 160 || hasControlCharacter(baseName)) {
    throw new AppError(400, "invalid_filename", "Media filenames must be between 1 and 160 characters.");
  }
  const extension = baseName.split(".").at(-1)?.toLowerCase();
  if (extension && detected.validExtensions.includes(extension)) return baseName;
  const stem = baseName.replace(/\.[^.]*$/u, "") || "upload";
  return `${stem}.${detected.extension}`;
}

function contentDisposition(fileName: string): string {
  return `inline; filename="media"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code <= 0x1f || code === 0x7f;
  });
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declaredLength = Number.parseInt(request.headers.get("content-length") ?? "0", 10);
  if (declaredLength > maxBytes) throw mediaTooLarge(maxBytes);
  if (!request.body) throw new AppError(400, "empty_media", "The uploaded media file is empty.");

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const result = await reader.read();
    if (result.done) break;
    total += result.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw mediaTooLarge(maxBytes);
    }
    chunks.push(result.value);
  }
  if (total === 0) throw new AppError(400, "empty_media", "The uploaded media file is empty.");

  // Media uploads are explicitly bounded, keeping this buffer well below the
  // Worker memory ceiling while allowing signature and checksum validation.
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function mediaTooLarge(maxBytes: number): AppError {
  return new AppError(413, "media_too_large", `Media files cannot exceed ${maxBytes} bytes.`);
}

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((value, index) => bytes[index] === value);
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.slice(offset, offset + length));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function escapeXml(value: string): string {
  return escapeHtml(value).replaceAll("'", "&apos;");
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
