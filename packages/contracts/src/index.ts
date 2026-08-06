export type GitProvenance = {
  branch?: string;
  commit?: string;
  dirty?: boolean;
  remote?: string;
  subject?: string;
};

export type PlanSummary = {
  createdAt: string;
  description: string | null;
  id: string;
  latestVersion: number;
  publicUrl: string;
  updatedAt: string;
  versionCount: number;
};

export type PlanVersion = {
  byteSize: number;
  contentSha256: string;
  createdAt: string;
  git: GitProvenance | null;
  publicUrl: string;
  version: number;
};

export type UploadPlanResponse = {
  plan: PlanSummary;
  version: PlanVersion;
};

export type MediaKind = "image" | "video";

export type MediaAsset = {
  byteSize: number;
  contentSha256: string;
  contentType: string;
  createdAt: string;
  fileName: string;
  id: string;
  kind: MediaKind;
  posterUrl: string | null;
  publicUrl: string;
  rawUrl: string;
};

export type UploadMediaResponse = {
  asset: MediaAsset;
};

export type ApiKeySummary = {
  createdAt: string;
  id: string;
  lastUsedAt: string | null;
  name: string;
  prefix: string;
};

export type CreatedApiKey = ApiKeySummary & {
  key: string;
};

export type DeviceAuthStart = {
  deviceCode: string;
  expiresAt: string;
  intervalSeconds: number;
  userCode: string;
  verificationUrl: string;
};

export type DeviceAuthTokenResponse =
  | { status: "pending" }
  | { status: "expired" }
  | { status: "approved"; apiKey: string };

export type MeResponse = {
  account: { email: string | null; id: string; name: string };
};

export type ApiError = {
  error: {
    code: string;
    message: string;
  };
};
