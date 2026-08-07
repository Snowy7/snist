import type { ApiError } from "@snist/contracts";
import { timingSafeEqual } from "node:crypto";

const encoder = new TextEncoder();

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function errorResponse(error: AppError): Response {
  const body: ApiError = { error: { code: error.code, message: error.message } };
  return Response.json(
    body,
    { status: error.status },
  );
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function randomToken(byteCount = 32): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export function randomPlanId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function bytesToHex(bytes: ArrayBuffer | ArrayBufferView): string {
  const view = bytes instanceof ArrayBuffer
    ? new Uint8Array(bytes)
    : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  return Array.from(view, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

export async function sha256(value: string | ArrayBuffer): Promise<ArrayBuffer> {
  const input = typeof value === "string" ? encoder.encode(value) : value;
  return crypto.subtle.digest("SHA-256", input);
}

export async function sha256Hex(value: string | ArrayBuffer): Promise<string> {
  return bytesToHex(await sha256(value));
}

export async function secureStringEqual(left: string, right: string): Promise<boolean> {
  const [leftHash, rightHash] = await Promise.all([sha256(left), sha256(right)]);
  return timingSafeEqual(new Uint8Array(leftHash), new Uint8Array(rightHash));
}

export function planSecurityHeaders(): Headers {
  return new Headers({
    "Content-Security-Policy": [
      "default-src 'none'",
      "base-uri 'none'",
      "connect-src https: wss:",
      "font-src data: https:",
      "form-action 'none'",
      "frame-ancestors 'none'",
      "img-src data: https:",
      "media-src data: https:",
      "object-src 'none'",
      "script-src 'unsafe-inline' blob: https:",
      "style-src 'unsafe-inline' https:",
      "worker-src blob: https:",
      "sandbox allow-downloads allow-same-origin allow-scripts",
    ].join("; "),
    "Cross-Origin-Opener-Policy": "same-origin",
    "Permissions-Policy": "camera=(), geolocation=(), microphone=(), payment=(), usb=()",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  });
}

export function assertSameOrigin(request: Request, env: Env): void {
  const origin = request.headers.get("origin");
  const requestUrl = new URL(request.url);
  const allowed = new Set([env.APP_ORIGIN, requestUrl.origin]);
  if (origin && !allowed.has(origin)) {
    throw new AppError(403, "invalid_origin", "This request came from an untrusted origin.");
  }
}

export function getPlanIdFromHostname(hostname: string, env: Env): string | null {
  if (!hostname.endsWith(env.PLAN_HOST_SUFFIX)) return null;
  const planId = hostname.slice(0, -env.PLAN_HOST_SUFFIX.length);
  if (!/^[a-z0-9][a-z0-9-]{5,47}$/u.test(planId) || planId.includes(".")) return null;
  if (["api", "app", "media", "www"].includes(planId)) return null;
  return planId;
}
