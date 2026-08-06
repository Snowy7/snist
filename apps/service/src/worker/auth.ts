import type {
  ApiKeySummary,
  CreatedApiKey,
  DeviceAuthStart,
  DeviceAuthTokenResponse,
  MeResponse,
} from "@snist/contracts";
import { type } from "arktype";
import { Hono } from "hono";
import type { ApiKeyRow, DeviceAuthorizationRow } from "./db";
import { createAuth } from "./better-auth";
import {
  AppError,
  assertSameOrigin,
  nowIso,
  randomToken,
  secureStringEqual,
  sha256Hex,
} from "./lib";

const createKeyBody = type({ name: "1 <= string <= 80" });
const approveDeviceBody = type({ userCode: "string" });
const pollDeviceBody = type({ deviceCode: "string >= 20" });

export type Principal = {
  accountId: string;
  apiKeyId: string | null;
  method: "api_key" | "bootstrap" | "user";
};

type HonoEnv = { Bindings: Env };

export const authRoutes = new Hono<HonoEnv>();

function bearerToken(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return null;
  const token = authorization.slice("Bearer ".length).trim();
  return token || null;
}

async function authenticateApiKey(
  token: string,
  env: Env,
): Promise<Principal | null> {
  if (await secureStringEqual(token, env.BOOTSTRAP_API_KEY)) {
    return { accountId: "admin", apiKeyId: null, method: "bootstrap" };
  }

  const tokenHash = await sha256Hex(token);
  const key = await env.DB.prepare(
    `SELECT id, account_id, name, token_prefix, token_hash, created_at, last_used_at, revoked_at
     FROM api_keys
     WHERE token_hash = ? AND revoked_at IS NULL`,
  ).bind(tokenHash).first<ApiKeyRow>();

  if (!key) return null;

  await env.DB.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?")
    .bind(nowIso(), key.id)
    .run();

  return { accountId: key.account_id, apiKeyId: key.id, method: "api_key" };
}

async function authenticateUser(request: Request, env: Env): Promise<Principal | null> {
  const session = await createAuth(env).api.getSession({ headers: request.headers });
  if (!session) return null;

  const accountId = `user_${session.user.id}`;
  await env.DB.prepare(
    `INSERT INTO accounts (id, name, created_at, auth_user_id, email)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       auth_user_id = excluded.auth_user_id,
       email = excluded.email`,
  ).bind(accountId, session.user.name, nowIso(), session.user.id, session.user.email).run();

  return { accountId, apiKeyId: null, method: "user" };
}

export async function requirePrincipal(
  request: Request,
  env: Env,
): Promise<Principal> {
  const token = bearerToken(request);
  const principal = token
    ? await authenticateApiKey(token, env)
    : await authenticateUser(request, env);

  if (!principal) throw new AppError(401, "unauthorized", "Sign in or provide a valid Snist API key.");
  return principal;
}

async function createApiKey(
  env: Env,
  accountId: string,
  name: string,
): Promise<CreatedApiKey> {
  const id = crypto.randomUUID();
  const prefix = randomToken(6).toLowerCase();
  const key = `snist_sk_${prefix}_${randomToken(32)}`;
  const createdAt = nowIso();

  await env.DB.prepare(
    `INSERT INTO api_keys (id, account_id, name, token_prefix, token_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(id, accountId, name, prefix, await sha256Hex(key), createdAt).run();

  return { id, name, prefix, key, createdAt, lastUsedAt: null };
}

authRoutes.get("/me", async (c) => {
  const principal = await requirePrincipal(c.req.raw, c.env);
  const account = await c.env.DB.prepare("SELECT id, name, email FROM accounts WHERE id = ?")
    .bind(principal.accountId)
    .first<{ id: string; name: string; email: string | null }>();
  if (!account) throw new AppError(401, "unknown_account", "The account no longer exists.");
  return c.json<MeResponse>({ account });
});

authRoutes.get("/api-keys", async (c) => {
  const principal = await requirePrincipal(c.req.raw, c.env);
  const result = await c.env.DB.prepare(
    `SELECT id, name, token_prefix, created_at, last_used_at
     FROM api_keys
     WHERE account_id = ? AND revoked_at IS NULL
     ORDER BY created_at DESC`,
  ).bind(principal.accountId).all<Pick<ApiKeyRow, "id" | "name" | "token_prefix" | "created_at" | "last_used_at">>();

  const keys: ApiKeySummary[] = result.results.map((row) => ({
    id: row.id,
    name: row.name,
    prefix: row.token_prefix,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  }));
  return c.json(keys);
});

authRoutes.post("/api-keys", async (c) => {
  const principal = await requirePrincipal(c.req.raw, c.env);
  if (principal.method === "user") assertSameOrigin(c.req.raw, c.env);
  const value = createKeyBody(await c.req.raw.json<unknown>());
  if (value instanceof type.errors) {
    throw new AppError(400, "invalid_request", "API key names must be between 1 and 80 characters.");
  }
  return c.json(await createApiKey(c.env, principal.accountId, value.name.trim()), 201);
});

authRoutes.delete("/api-keys/:id", async (c) => {
  const principal = await requirePrincipal(c.req.raw, c.env);
  if (principal.method === "user") assertSameOrigin(c.req.raw, c.env);
  const result = await c.env.DB.prepare(
    "UPDATE api_keys SET revoked_at = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL",
  ).bind(nowIso(), c.req.param("id"), principal.accountId).run();
  if (result.meta.changes === 0) throw new AppError(404, "not_found", "API key not found.");
  return c.body(null, 204);
});

authRoutes.post("/device-auth/start", async (c) => {
  await enforceAuthRateLimit(c.req.raw, c.env, "device-start");
  const deviceCode = randomToken(32);
  const userCode = createUserCode();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  await c.env.DB.prepare(
    `INSERT INTO device_authorizations
      (id, device_code_hash, user_code, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).bind(
    crypto.randomUUID(),
    await sha256Hex(deviceCode),
    userCode,
    expiresAt,
    nowIso(),
  ).run();

  return c.json<DeviceAuthStart>({
    deviceCode,
    userCode,
    expiresAt,
    intervalSeconds: 3,
    verificationUrl: `${c.env.APP_ORIGIN}/cli/auth?user_code=${encodeURIComponent(userCode)}`,
  }, 201);
});

authRoutes.post("/device-auth/approve", async (c) => {
  assertSameOrigin(c.req.raw, c.env);
  const principal = await requirePrincipal(c.req.raw, c.env);
  if (principal.method !== "user") {
    throw new AppError(403, "session_required", "Sign in to approve CLI access.");
  }
  const value = approveDeviceBody(await c.req.raw.json<unknown>());
  if (value instanceof type.errors) throw new AppError(400, "invalid_request", "A user code is required.");

  const result = await c.env.DB.prepare(
    `UPDATE device_authorizations
     SET account_id = ?, approved_at = ?
     WHERE user_code = ? AND approved_at IS NULL AND consumed_at IS NULL AND expires_at > ?`,
  ).bind(principal.accountId, nowIso(), value.userCode.toUpperCase(), nowIso()).run();
  if (result.meta.changes === 0) {
    throw new AppError(404, "invalid_code", "That CLI code is invalid or expired.");
  }
  return c.body(null, 204);
});

authRoutes.post("/device-auth/token", async (c) => {
  const value = pollDeviceBody(await c.req.raw.json<unknown>());
  if (value instanceof type.errors) throw new AppError(400, "invalid_request", "A device code is required.");
  const deviceCodeHash = await sha256Hex(value.deviceCode);
  const authorization = await c.env.DB.prepare(
    `SELECT id, device_code_hash, user_code, account_id, expires_at, approved_at, consumed_at
     FROM device_authorizations WHERE device_code_hash = ?`,
  ).bind(deviceCodeHash).first<DeviceAuthorizationRow>();

  if (!authorization || authorization.expires_at <= nowIso()) {
    return c.json<DeviceAuthTokenResponse>({ status: "expired" });
  }
  if (!authorization.approved_at || !authorization.account_id) {
    return c.json<DeviceAuthTokenResponse>({ status: "pending" });
  }
  if (authorization.consumed_at) {
    throw new AppError(409, "already_consumed", "This CLI authorization has already been used.");
  }

  const id = crypto.randomUUID();
  const prefix = randomToken(6).toLowerCase();
  const apiKey = `snist_sk_${prefix}_${randomToken(32)}`;
  const createdAt = nowIso();
  const results = await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO api_keys (id, account_id, name, token_prefix, token_hash, created_at)
       SELECT ?, account_id, ?, ?, ?, ? FROM device_authorizations
       WHERE id = ? AND consumed_at IS NULL AND approved_at IS NOT NULL`,
    ).bind(
      id,
      `CLI ${createdAt.slice(0, 10)}`,
      prefix,
      await sha256Hex(apiKey),
      createdAt,
      authorization.id,
    ),
    c.env.DB.prepare(
      "UPDATE device_authorizations SET api_key_id = ?, consumed_at = ? WHERE id = ? AND consumed_at IS NULL",
    ).bind(id, createdAt, authorization.id),
  ]);

  if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
    throw new AppError(409, "already_consumed", "This CLI authorization has already been used.");
  }
  return c.json<DeviceAuthTokenResponse>({ status: "approved", apiKey });
});

function createUserCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const characters = Array.from(bytes, (byte) => alphabet[byte % alphabet.length] ?? "X");
  return `${characters.slice(0, 4).join("")}-${characters.slice(4).join("")}`;
}

async function enforceAuthRateLimit(request: Request, env: Env, action: string): Promise<void> {
  const actor = request.headers.get("cf-connecting-ip") ?? "local";
  const result = await env.AUTH_RATE_LIMITER.limit({ key: `${action}:${actor}` });
  if (!result.success) throw new AppError(429, "rate_limited", "Too many authentication attempts. Try again shortly.");
}
