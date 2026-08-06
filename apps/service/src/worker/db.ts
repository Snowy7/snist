export type AccountRow = {
  created_at: string;
  id: string;
  name: string;
};

export type ApiKeyRow = {
  account_id: string;
  created_at: string;
  id: string;
  last_used_at: string | null;
  name: string;
  revoked_at: string | null;
  token_hash: string;
  token_prefix: string;
};

export type SessionRow = {
  account_id: string;
  expires_at: string;
  id: string;
  token_hash: string;
};

export type PlanRow = {
  account_id: string;
  created_at: string;
  description: string | null;
  id: string;
  latest_version: number;
  updated_at: string;
};

export type PlanVersionRow = {
  byte_size: number;
  content_sha256: string;
  created_at: string;
  git_json: string | null;
  object_key: string;
  plan_id: string;
  version: number;
};

export type DeviceAuthorizationRow = {
  account_id: string | null;
  approved_at: string | null;
  consumed_at: string | null;
  device_code_hash: string;
  expires_at: string;
  id: string;
  user_code: string;
};

export type MediaAssetRow = {
  account_id: string;
  byte_size: number;
  content_sha256: string;
  content_type: string;
  created_at: string;
  file_name: string;
  id: string;
  kind: "image" | "video";
  object_key: string;
};
