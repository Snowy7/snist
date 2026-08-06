import type {
  GitProvenance,
  PlanSummary,
  PlanVersion,
  UploadPlanResponse,
} from "@snist/contracts";
import { Hono } from "hono";
import type { PlanRow, PlanVersionRow } from "./db";
import { requirePrincipal } from "./auth";
import {
  AppError,
  nowIso,
  planSecurityHeaders,
  randomPlanId,
  sha256,
  sha256Hex,
} from "./lib";

type HonoEnv = { Bindings: Env };

export const planRoutes = new Hono<HonoEnv>();

const planIdPattern = /^[a-z0-9][a-z0-9-]{5,47}$/u;

planRoutes.post("/plans", async (c) => {
  const principal = await requirePrincipal(c.req.raw, c.env);
  const rateLimit = await c.env.UPLOAD_RATE_LIMITER.limit({ key: principal.accountId });
  if (!rateLimit.success) {
    throw new AppError(429, "rate_limited", "This account is publishing too quickly. Try again shortly.");
  }
  const contentType = c.req.header("content-type")?.toLowerCase() ?? "";
  if (!contentType.startsWith("text/html")) {
    throw new AppError(415, "html_required", "Plans must be uploaded with Content-Type: text/html.");
  }

  const maxBytes = Number.parseInt(c.env.MAX_HTML_BYTES, 10);
  const bytes = await readBoundedBody(c.req.raw, maxBytes);
  validateHtml(bytes);

  const requestedPlanId = c.req.header("x-snist-plan-id")?.trim().toLowerCase();
  if (requestedPlanId && !planIdPattern.test(requestedPlanId)) {
    throw new AppError(400, "invalid_plan_id", "The supplied plan ID is not valid.");
  }

  const existing = requestedPlanId
    ? await c.env.DB.prepare(
      "SELECT id, account_id, description, latest_version, created_at, updated_at FROM plans WHERE id = ?",
    ).bind(requestedPlanId).first<PlanRow>()
    : null;

  if (requestedPlanId && !existing) {
    throw new AppError(404, "plan_not_found", "That plan no longer exists. Upload with --new to create another.");
  }
  if (existing && existing.account_id !== principal.accountId) {
    throw new AppError(403, "forbidden", "This plan belongs to another account.");
  }

  const planId = existing?.id ?? randomPlanId();
  const version = (existing?.latest_version ?? 0) + 1;
  const uploadedAt = nowIso();
  const descriptionHeader = c.req.header("x-snist-description");
  const description = descriptionHeader === undefined
    ? existing?.description ?? null
    : normalizeDescription(descriptionHeader);
  const git = readGitProvenance(c.req.raw.headers);
  const contentBuffer = toArrayBuffer(bytes);
  const contentHashBytes = await sha256(contentBuffer);
  const contentHash = await sha256Hex(contentBuffer);
  const objectKey = `plans/${planId}/${crypto.randomUUID()}.html`;

  await c.env.PLANS.put(objectKey, bytes, {
    httpMetadata: {
      contentType: "text/html; charset=utf-8",
      contentDisposition: "inline",
    },
    customMetadata: {
      planId,
      version: String(version),
      uploadedAt,
    },
    sha256: contentHashBytes,
  });

  try {
    if (existing) {
      const results = await c.env.DB.batch([
        c.env.DB.prepare(
          `UPDATE plans SET description = ?, latest_version = ?, updated_at = ?
           WHERE id = ? AND account_id = ? AND latest_version = ?`,
        ).bind(description, version, uploadedAt, planId, principal.accountId, existing.latest_version),
        c.env.DB.prepare(
          `INSERT INTO plan_versions
            (plan_id, version, object_key, content_sha256, byte_size, git_json, created_by_api_key_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          planId,
          version,
          objectKey,
          contentHash,
          bytes.byteLength,
          git ? JSON.stringify(git) : null,
          principal.apiKeyId,
          uploadedAt,
        ),
      ]);
      if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
        throw new AppError(409, "version_conflict", "Another upload updated this plan. Retry the upload.");
      }
    } else {
      const results = await c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO plans (id, account_id, description, latest_version, created_at, updated_at)
           VALUES (?, ?, ?, 1, ?, ?)`,
        ).bind(planId, principal.accountId, description, uploadedAt, uploadedAt),
        c.env.DB.prepare(
          `INSERT INTO plan_versions
            (plan_id, version, object_key, content_sha256, byte_size, git_json, created_by_api_key_id, created_at)
           VALUES (?, 1, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          planId,
          objectKey,
          contentHash,
          bytes.byteLength,
          git ? JSON.stringify(git) : null,
          principal.apiKeyId,
          uploadedAt,
        ),
      ]);
      if (results.some((result) => result.meta.changes !== 1)) {
        throw new AppError(409, "plan_conflict", "The generated plan ID collided. Retry the upload.");
      }
    }
  } catch (error) {
    await c.env.PLANS.delete(objectKey);
    if (error instanceof AppError) throw error;
    console.error(JSON.stringify({ message: "plan metadata write failed", planId, error: errorMessage(error) }));
    throw new AppError(409, "version_conflict", "The plan changed while this version was uploading. Retry it.");
  }

  const plan: PlanSummary = {
    id: planId,
    description,
    latestVersion: version,
    versionCount: version,
    publicUrl: planPublicUrl(planId),
    createdAt: existing?.created_at ?? uploadedAt,
    updatedAt: uploadedAt,
  };
  const planVersion: PlanVersion = {
    version,
    byteSize: bytes.byteLength,
    contentSha256: contentHash,
    git,
    publicUrl: versionPublicUrl(planId, version),
    createdAt: uploadedAt,
  };
  return c.json<UploadPlanResponse>({ plan, version: planVersion }, existing ? 200 : 201);
});

planRoutes.get("/plans", async (c) => {
  const principal = await requirePrincipal(c.req.raw, c.env);
  const result = await c.env.DB.prepare(
    `SELECT id, account_id, description, latest_version, created_at, updated_at
     FROM plans WHERE account_id = ? ORDER BY updated_at DESC LIMIT 200`,
  ).bind(principal.accountId).all<PlanRow>();

  const plans = result.results.map(planSummaryFromRow);
  return c.json(plans);
});

planRoutes.get("/plans/:id/versions", async (c) => {
  const principal = await requirePrincipal(c.req.raw, c.env);
  const plan = await c.env.DB.prepare(
    "SELECT id, account_id, description, latest_version, created_at, updated_at FROM plans WHERE id = ?",
  ).bind(c.req.param("id")).first<PlanRow>();
  if (plan?.account_id !== principal.accountId) {
    throw new AppError(404, "plan_not_found", "Plan not found.");
  }

  const result = await c.env.DB.prepare(
    `SELECT plan_id, version, object_key, content_sha256, byte_size, git_json, created_at
     FROM plan_versions WHERE plan_id = ? ORDER BY version DESC`,
  ).bind(plan.id).all<PlanVersionRow>();
  return c.json(result.results.map(planVersionFromRow));
});

export async function servePlan(
  request: Request,
  env: Env,
  planId: string,
  requestedVersion?: number,
): Promise<Response> {
  const plan = await env.DB.prepare(
    "SELECT id, latest_version FROM plans WHERE id = ?",
  ).bind(planId).first<Pick<PlanRow, "id" | "latest_version">>();
  if (!plan) throw new AppError(404, "plan_not_found", "This plan does not exist.");

  const version = requestedVersion ?? plan.latest_version;
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new AppError(404, "version_not_found", "This plan version does not exist.");
  }

  const row = await env.DB.prepare(
    `SELECT plan_id, version, object_key, content_sha256, byte_size, git_json, created_at
     FROM plan_versions WHERE plan_id = ? AND version = ?`,
  ).bind(planId, version).first<PlanVersionRow>();
  if (!row) throw new AppError(404, "version_not_found", "This plan version does not exist.");

  const etag = `"${row.content_sha256}"`;
  const headers = planSecurityHeaders();
  headers.set("Cache-Control", requestedVersion !== undefined
    ? "public, max-age=31536000, immutable"
    : "public, max-age=0, must-revalidate");
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("ETag", etag);
  headers.set("X-Snist-Plan-Id", planId);
  headers.set("X-Snist-Plan-Version", String(version));

  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  if (request.method === "HEAD") {
    headers.set("Content-Length", String(row.byte_size));
    return new Response(null, { headers });
  }

  const object = await env.PLANS.get(row.object_key);
  if (!object) {
    console.error(JSON.stringify({ message: "plan object missing", planId, version, objectKey: row.object_key }));
    throw new AppError(500, "object_missing", "This plan version is temporarily unavailable.");
  }
  return new Response(object.body, { headers });
}

export function requestedPlanVersion(pathname: string): number | undefined {
  if (pathname === "/" || pathname === "/raw") return undefined;
  const match = /^\/v\/(\d+)(?:\/raw)?\/?$/u.exec(pathname);
  if (!match?.[1]) throw new AppError(404, "not_found", "This plan route does not exist.");
  const version = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new AppError(404, "version_not_found", "This plan version does not exist.");
  }
  return version;
}

function planSummaryFromRow(row: PlanRow): PlanSummary {
  return {
    id: row.id,
    description: row.description,
    latestVersion: row.latest_version,
    versionCount: row.latest_version,
    publicUrl: planPublicUrl(row.id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function planVersionFromRow(row: PlanVersionRow): PlanVersion {
  return {
    version: row.version,
    byteSize: row.byte_size,
    contentSha256: row.content_sha256,
    git: parseGit(row.git_json),
    publicUrl: versionPublicUrl(row.plan_id, row.version),
    createdAt: row.created_at,
  };
}

function planPublicUrl(planId: string): string {
  return `https://${planId}.snist.dev`;
}

function versionPublicUrl(planId: string, version: number): string {
  return `${planPublicUrl(planId)}/v/${version}`;
}

function normalizeDescription(value: string): string | null {
  const normalized = value.trim();
  if (normalized.length > 280) {
    throw new AppError(400, "description_too_long", "Descriptions cannot exceed 280 characters.");
  }
  return normalized.length > 0 ? normalized : null;
}

function readGitProvenance(headers: Headers): GitProvenance | null {
  const values: GitProvenance = {};
  const branch = boundedHeader(headers, "x-snist-git-branch", 200);
  const commit = boundedHeader(headers, "x-snist-git-commit", 80);
  const remote = boundedHeader(headers, "x-snist-git-remote", 500);
  const subject = boundedHeader(headers, "x-snist-git-subject", 500);
  const dirty = headers.get("x-snist-git-dirty");
  if (branch) values.branch = branch;
  if (commit) values.commit = commit;
  if (remote) values.remote = remote;
  if (subject) values.subject = subject;
  if (dirty === "true" || dirty === "false") values.dirty = dirty === "true";
  return Object.keys(values).length > 0 ? values : null;
}

function boundedHeader(headers: Headers, name: string, maxLength: number): string | undefined {
  const value = headers.get(name)?.trim();
  if (!value) return undefined;
  if (value.length > maxLength) throw new AppError(400, "metadata_too_long", `${name} is too long.`);
  return value;
}

function parseGit(json: string | null): GitProvenance | null {
  if (!json) return null;
  try {
    const value: unknown = JSON.parse(json);
    if (!isRecord(value)) return null;

    const git: GitProvenance = {};
    if (typeof value.branch === "string") git.branch = value.branch;
    if (typeof value.commit === "string") git.commit = value.commit;
    if (typeof value.remote === "string") git.remote = value.remote;
    if (typeof value.subject === "string") git.subject = value.subject;
    if (typeof value.dirty === "boolean") git.dirty = value.dirty;
    return Object.keys(git).length > 0 ? git : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declaredLength = Number.parseInt(request.headers.get("content-length") ?? "0", 10);
  if (declaredLength > maxBytes) throw new AppError(413, "plan_too_large", `Plans cannot exceed ${maxBytes} bytes.`);
  if (!request.body) throw new AppError(400, "empty_plan", "The uploaded plan is empty.");

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const result = await reader.read();
    if (result.done) break;
    total += result.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new AppError(413, "plan_too_large", `Plans cannot exceed ${maxBytes} bytes.`);
    }
    chunks.push(result.value);
  }

  if (total === 0) throw new AppError(400, "empty_plan", "The uploaded plan is empty.");
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function validateHtml(bytes: Uint8Array): void {
  let html: string;
  try {
    html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new AppError(400, "invalid_utf8", "Plans must be valid UTF-8 HTML.");
  }
  if (!/<(?:!doctype\s+html|html)(?:\s|>)/iu.test(html)) {
    throw new AppError(400, "invalid_html", "Upload a complete HTML document.");
  }
  if (/<meta\b[^>]*http-equiv\s*=\s*["']?refresh\b/iu.test(html)) {
    throw new AppError(400, "unsafe_html", "Meta-refresh redirects are not allowed in plans.");
  }
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
