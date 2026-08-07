import type { MediaAsset, UploadMediaResponse, UploadPlanResponse } from "@snist/contracts";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const bootstrapKey = "snist_test_bootstrap_key_1234567890";
const htmlV1 = "<!doctype html><html><head><title>Plan</title></head><body><h1>Version one</h1></body></html>";
const htmlV2 = "<!doctype html><html><head><title>Plan</title></head><body><h1>Version two</h1></body></html>";

describe("plan publishing", () => {
  it("publishes exact interactive HTML on an isolated public origin", async () => {
    const upload = await uploadPlan(htmlV1);
    expect(upload.response.status).toBe(201);

    const published = await exports.default.fetch(`https://${upload.body.plan.id}.snist.dev/`);
    expect(published.status).toBe(200);
    expect(await published.text()).toBe(htmlV1);
    expect(published.headers.get("x-snist-plan-version")).toBe("1");
    const securityPolicy = published.headers.get("content-security-policy");
    expect(securityPolicy).toContain("script-src 'unsafe-inline' blob: https:");
    expect(securityPolicy).toContain("connect-src https: wss:");
    expect(securityPolicy).toContain("sandbox allow-downloads allow-same-origin allow-scripts");
  });

  it("keeps pinned versions immutable while latest advances", async () => {
    const first = await uploadPlan(htmlV1);
    const second = await uploadPlan(htmlV2, first.body.plan.id);
    expect(second.response.status).toBe(200);
    expect(second.body.version.version).toBe(2);

    const latest = await exports.default.fetch(`https://${first.body.plan.id}.snist.dev/`);
    const pinned = await exports.default.fetch(`https://${first.body.plan.id}.snist.dev/v/1`);
    expect(await latest.text()).toBe(htmlV2);
    expect(await pinned.text()).toBe(htmlV1);
    expect(pinned.headers.get("cache-control")).toContain("immutable");
  });

  it("rejects unsafe redirect documents", async () => {
    const response = await exports.default.fetch("https://snist.dev/api/plans", {
      method: "POST",
      headers: authenticatedHeaders(),
      body: "<!doctype html><html><head><meta http-equiv=refresh content='0;url=https://example.com'></head></html>",
    });
    expect(response.status).toBe(400);
    expect(await response.json<{ error: { code: string } }>()).toMatchObject({ error: { code: "unsafe_html" } });
  });

  it("does not let another account update a plan", async () => {
    const first = await uploadPlan(htmlV1);
    const otherKey = "snist_sk_other_abcdefghijklmnopqrstuvwxyz123456";
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(otherKey));
    const hashHex = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
    await env.DB.batch([
      env.DB.prepare("INSERT INTO accounts (id, name, created_at) VALUES ('other', 'Other', ?)").bind(new Date().toISOString()),
      env.DB.prepare(
        "INSERT INTO api_keys (id, account_id, name, token_prefix, token_hash, created_at) VALUES ('other-key', 'other', 'Other', 'other', ?, ?)",
      ).bind(hashHex, new Date().toISOString()),
    ]);

    const headers = authenticatedHeaders(otherKey);
    headers.set("X-Snist-Plan-Id", first.body.plan.id);
    const response = await exports.default.fetch("https://snist.dev/api/plans", {
      method: "POST",
      headers,
      body: htmlV2,
    });
    expect(response.status).toBe(403);
  });
});

describe("account authentication", () => {
  it("creates a user workspace and manages its API keys", async () => {
    const signup = await exports.default.fetch("https://snist.dev/api/auth/sign-up/email", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://snist.dev",
      },
      body: JSON.stringify({
        email: "member@example.com",
        name: "Test Member",
        password: "correct-horse-battery-staple",
      }),
    });

    expect(signup.status).toBe(200);
    const setCookie = signup.headers.get("set-cookie");
    expect(setCookie).toBeTruthy();
    const cookie = setCookie?.split(";", 1)[0] ?? "";

    const me = await exports.default.fetch("https://snist.dev/api/me", {
      headers: { Cookie: cookie },
    });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      account: { email: "member@example.com", name: "Test Member" },
    });

    const created = await exports.default.fetch("https://snist.dev/api/api-keys", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        Origin: "https://snist.dev",
      },
      body: JSON.stringify({ name: "Test laptop" }),
    });
    expect(created.status).toBe(201);
    const key = await created.json<{ id: string; key: string }>();
    expect(key.key).toMatch(/^snist_sk_/u);

    const revoked = await exports.default.fetch(`https://snist.dev/api/api-keys/${key.id}`, {
      method: "DELETE",
      headers: { Cookie: cookie, Origin: "https://snist.dev" },
    });
    expect(revoked.status).toBe(204);

    const listed = await exports.default.fetch("https://snist.dev/api/api-keys", {
      headers: { Cookie: cookie },
    });
    expect(await listed.json()).toEqual([]);
  });
});

describe("PR media publishing", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  const mp4 = new Uint8Array([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x00, 0x00,
    0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x32,
  ]);

  it("publishes an immutable image URL suitable for PR Markdown", async () => {
    const upload = await uploadMedia(png, "image/png", "checkout state.png");
    expect(upload.response.status).toBe(201);
    expect(upload.body.asset).toMatchObject({
      contentType: "image/png",
      fileName: "checkout state.png",
      kind: "image",
      posterUrl: null,
    });

    const published = await exports.default.fetch(upload.body.asset.rawUrl);
    expect(published.status).toBe(200);
    expect(new Uint8Array(await published.arrayBuffer())).toEqual(png);
    expect(published.headers.get("cache-control")).toContain("immutable");
    expect(published.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
  });

  it("provides a poster, player page, and byte ranges for PR videos", async () => {
    const upload = await uploadMedia(mp4, "video/mp4", "demo.mp4");
    expect(upload.response.status).toBe(201);
    expect(upload.body.asset.kind).toBe("video");
    expect(upload.body.asset.posterUrl).toMatch(/\/poster\.svg$/u);

    const poster = await exports.default.fetch(upload.body.asset.posterUrl ?? "");
    expect(poster.status).toBe(200);
    expect(poster.headers.get("content-type")).toContain("image/svg+xml");
    expect(await poster.text()).toContain("demo.mp4");

    const page = await exports.default.fetch(upload.body.asset.publicUrl);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("media-src 'self'");
    expect(await page.text()).toContain("<video controls");

    const range = await exports.default.fetch(upload.body.asset.rawUrl, { headers: { Range: "bytes=4-7" } });
    expect(range.status).toBe(206);
    expect(range.headers.get("content-range")).toBe(`bytes 4-7/${mp4.byteLength}`);
    expect(new Uint8Array(await range.arrayBuffer())).toEqual(new TextEncoder().encode("ftyp"));
  });

  it("lists account media and removes deleted assets", async () => {
    const upload = await uploadMedia(png, "image/png", "dashboard.png");

    const listed = await exports.default.fetch("https://snist.dev/api/media", {
      headers: authenticatedHeaders(),
    });
    expect(listed.status).toBe(200);
    const listedAssets = await listed.json<MediaAsset[]>();
    expect(listedAssets[0]).toEqual(upload.body.asset);

    const deleted = await exports.default.fetch(`https://snist.dev/api/media/${upload.body.asset.id}`, {
      method: "DELETE",
      headers: authenticatedHeaders(),
    });
    expect(deleted.status).toBe(204);

    const listedAfterDelete = await exports.default.fetch("https://snist.dev/api/media", {
      headers: authenticatedHeaders(),
    });
    expect((await listedAfterDelete.json<MediaAsset[]>()).some((asset) => asset.id === upload.body.asset.id)).toBe(false);

    const published = await exports.default.fetch(upload.body.asset.rawUrl);
    expect(published.status).toBe(404);
  });

  it("rejects a media type that disagrees with the file signature", async () => {
    const response = await exports.default.fetch("https://snist.dev/api/media", {
      method: "POST",
      headers: {
        ...Object.fromEntries(authenticatedHeaders()),
        "Content-Type": "video/mp4",
        "X-Snist-Filename": "not-video.mp4",
      },
      body: png,
    });
    expect(response.status).toBe(415);
    expect(await response.json<{ error: { code: string } }>()).toMatchObject({
      error: { code: "media_type_mismatch" },
    });
  });
});

async function uploadPlan(html: string, planId?: string): Promise<{ response: Response; body: UploadPlanResponse }> {
  const headers = authenticatedHeaders();
  if (planId) headers.set("X-Snist-Plan-Id", planId);
  const response = await exports.default.fetch("https://snist.dev/api/plans", {
    method: "POST",
    headers,
    body: html,
  });
  return { response, body: await response.clone().json<UploadPlanResponse>() };
}

async function uploadMedia(
  bytes: Uint8Array,
  contentType: string,
  fileName: string,
): Promise<{ response: Response; body: UploadMediaResponse }> {
  const headers = authenticatedHeaders();
  headers.set("Content-Type", contentType);
  headers.set("X-Snist-Filename", encodeURIComponent(fileName));
  const response = await exports.default.fetch("https://snist.dev/api/media", {
    method: "POST",
    headers,
    body: bytes,
  });
  return { response, body: await response.clone().json<UploadMediaResponse>() };
}

function authenticatedHeaders(key = bootstrapKey): Headers {
  return new Headers({
    Authorization: `Bearer ${key}`,
    "Content-Type": "text/html; charset=utf-8",
  });
}
