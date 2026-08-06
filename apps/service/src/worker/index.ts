import { Hono } from "hono";
import { authRoutes } from "./auth";
import { createAuth } from "./better-auth";
import { AppError, errorResponse, getPlanIdFromHostname } from "./lib";
import { isMediaHostname, mediaRoutes, serveMedia } from "./media";
import { planRoutes, requestedPlanVersion, servePlan } from "./plans";

type HonoEnv = { Bindings: Env };

const app = new Hono<HonoEnv>();

app.get("/healthz", (c) => c.json({ ok: true }));
app.on(["GET", "POST"], "/api/auth/*", async (c) => {
  const path = new URL(c.req.url).pathname;
  if (c.req.method === "POST" && (path.endsWith("/sign-in/email") || path.endsWith("/sign-up/email"))) {
    const actor = c.req.header("cf-connecting-ip") ?? "local";
    const result = await c.env.AUTH_RATE_LIMITER.limit({ key: `account-auth:${actor}` });
    if (!result.success) {
      return c.json({ error: { code: "rate_limited", message: "Too many attempts. Try again shortly." } }, 429);
    }
  }
  return createAuth(c.env).handler(c.req.raw);
});
app.route("/api", authRoutes);
app.route("/api", mediaRoutes);
app.route("/api", planRoutes);
app.all("/api/*", () => {
  throw new AppError(404, "not_found", "API route not found.");
});

app.notFound(async (c) => {
  const response = await c.env.ASSETS.fetch(c.req.raw);
  const headers = new Headers(response.headers);
  headers.set(
    "Content-Security-Policy",
    "default-src 'self'; base-uri 'none'; connect-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; img-src 'self' data: https://media.snist.dev; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'",
  );
  headers.set("Permissions-Policy", "camera=(), geolocation=(), microphone=(), payment=(), usb=()");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  return new Response(response.body, { status: response.status, headers });
});

app.onError((error) => {
  if (error instanceof AppError) return errorResponse(error);
  console.error(JSON.stringify({ message: "unhandled request error", error: errorMessage(error) }));
  return errorResponse(new AppError(500, "internal_error", "Something went wrong."));
});

export default {
  async fetch(request, env, ctx): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (isMediaHostname(url.hostname, env)) {
        assertReadableMethod(request, "Media");
        return await serveMedia(request, env, url.pathname);
      }

      const planId = getPlanIdFromHostname(url.hostname, env);
      if (planId) {
        assertReadableMethod(request, "Plans");
        return await servePlan(request, env, planId, requestedPlanVersion(url.pathname));
      }

      const pathPlan = parsePathPlan(url.pathname);
      if (pathPlan) {
        assertReadableMethod(request, "Plans");
        return await servePlan(request, env, pathPlan.planId, requestedPlanVersion(pathPlan.planPath));
      }

      return await app.fetch(request, env, ctx);
    } catch (error) {
      if (error instanceof AppError) return errorResponse(error);
      console.error(JSON.stringify({
        message: "unhandled worker error",
        error: errorMessage(error),
        path: new URL(request.url).pathname,
      }));
      return errorResponse(new AppError(500, "internal_error", "Something went wrong."));
    }
  },
} satisfies ExportedHandler<Env>;

function assertReadableMethod(request: Request, resource: string): void {
  if (request.method !== "GET" && request.method !== "HEAD") {
    throw new AppError(405, "method_not_allowed", `${resource} only supports GET and HEAD requests.`);
  }
}

function parsePathPlan(pathname: string): { planId: string; planPath: string } | null {
  const match = /^\/p\/([a-z0-9][a-z0-9-]{5,47})(\/.*)?$/u.exec(pathname);
  if (!match?.[1]) return null;
  return { planId: match[1], planPath: match[2] ?? "/" };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
