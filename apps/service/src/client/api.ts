import type {
  ApiKeySummary,
  CreatedApiKey,
  MediaAsset,
  MeResponse,
  PlanSummary,
  PlanVersion,
} from "@snist/contracts";

export class ApiRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers,
  });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const body: unknown = await response.json();
      if (isRecord(body) && isRecord(body.error) && typeof body.error.message === "string") {
        message = body.error.message;
      }
    } catch {
      // The status still gives callers a useful fallback for non-JSON errors.
    }
    throw new ApiRequestError(response.status, message);
  }
  if (response.status === 204) return undefined as T;
  return response.json<T>();
}

export const api = {
  me: () => request<MeResponse>("/api/me"),
  plans: () => request<PlanSummary[]>("/api/plans"),
  media: () => request<MediaAsset[]>("/api/media"),
  deleteMedia: (id: string) => request<undefined>(`/api/media/${id}`, { method: "DELETE" }),
  versions: (planId: string) => request<PlanVersion[]>(`/api/plans/${planId}/versions`),
  apiKeys: () => request<ApiKeySummary[]>("/api/api-keys"),
  createApiKey: (name: string) => request<CreatedApiKey>("/api/api-keys", {
    method: "POST",
    body: JSON.stringify({ name }),
  }),
  revokeApiKey: (id: string) => request<undefined>(`/api/api-keys/${id}`, { method: "DELETE" }),
  approveDevice: (userCode: string) => request<undefined>("/api/device-auth/approve", {
    method: "POST",
    body: JSON.stringify({ userCode }),
  }),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
