import type {
  ApiError,
  DeviceAuthStart,
  DeviceAuthTokenResponse,
  MeResponse,
  PlanSummary,
  UploadMediaResponse,
  UploadPlanResponse,
} from "@snist/contracts";

export class SnistApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export class SnistApi {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey?: string,
  ) {}

  async upload(
    html: ArrayBuffer,
    metadata: {
      description?: string;
      git?: { branch?: string; commit?: string; dirty?: boolean; remote?: string; subject?: string } | null;
      planId?: string;
    },
  ): Promise<UploadPlanResponse> {
    const headers = this.headers({ "Content-Type": "text/html; charset=utf-8" });
    if (metadata.planId) headers.set("X-Snist-Plan-Id", metadata.planId);
    if (metadata.description !== undefined) headers.set("X-Snist-Description", metadata.description);
    if (metadata.git?.branch) headers.set("X-Snist-Git-Branch", metadata.git.branch);
    if (metadata.git?.commit) headers.set("X-Snist-Git-Commit", metadata.git.commit);
    if (metadata.git?.remote) headers.set("X-Snist-Git-Remote", metadata.git.remote);
    if (metadata.git?.subject) headers.set("X-Snist-Git-Subject", metadata.git.subject);
    if (metadata.git?.dirty !== undefined) headers.set("X-Snist-Git-Dirty", String(metadata.git.dirty));
    return this.request<UploadPlanResponse>("/api/plans", { method: "POST", headers, body: html });
  }

  uploadMedia(media: ArrayBuffer, metadata: { contentType: string; fileName: string }): Promise<UploadMediaResponse> {
    const headers = this.headers({
      "Content-Type": metadata.contentType,
      "X-Snist-Filename": encodeURIComponent(metadata.fileName),
    });
    return this.request<UploadMediaResponse>("/api/media", { method: "POST", headers, body: media });
  }

  list(): Promise<PlanSummary[]> {
    return this.request<PlanSummary[]>("/api/plans", { headers: this.headers() });
  }

  me(): Promise<MeResponse> {
    return this.request<MeResponse>("/api/me", { headers: this.headers() });
  }

  startDeviceAuth(): Promise<DeviceAuthStart> {
    return this.request<DeviceAuthStart>("/api/device-auth/start", { method: "POST" });
  }

  pollDeviceAuth(deviceCode: string): Promise<DeviceAuthTokenResponse> {
    return this.request<DeviceAuthTokenResponse>("/api/device-auth/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceCode }),
    });
  }

  private headers(initial?: HeadersInit): Headers {
    const headers = new Headers(initial);
    if (this.apiKey) headers.set("Authorization", `Bearer ${this.apiKey}`);
    return headers;
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(new URL(path, this.baseUrl), init);
    if (!response.ok) {
      let message = `Snist request failed (${response.status})`;
      try {
        const body = await response.json() as ApiError;
        if (body.error.message) message = body.error.message;
      } catch {
        // Keep the status-based fallback for non-JSON responses.
      }
      throw new SnistApiError(response.status, message);
    }
    return response.json() as Promise<T>;
  }
}
