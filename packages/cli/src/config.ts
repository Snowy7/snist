import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type SnistConfig = {
  apiKey?: string;
  apiUrl?: string;
  planMappings?: Record<string, string>;
};

export function configPath(): string {
  const configRoot = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(configRoot, "snist", "config.json");
}

export async function readConfig(): Promise<SnistConfig> {
  try {
    const value: unknown = JSON.parse(await readFile(configPath(), "utf8"));
    return isConfig(value) ? value : {};
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return {};
    throw error;
  }
}

export async function writeConfig(config: SnistConfig): Promise<void> {
  const path = configPath();
  const directory = dirname(path);
  const temporaryPath = `${path}.${process.pid}.tmp`;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await rename(temporaryPath, path);
}

function isConfig(value: unknown): value is SnistConfig {
  if (!isRecord(value)) return false;
  if (value.apiKey !== undefined && typeof value.apiKey !== "string") return false;
  if (value.apiUrl !== undefined && typeof value.apiUrl !== "string") return false;
  if (value.planMappings !== undefined) {
    if (!isRecord(value.planMappings)) return false;
    if (Object.values(value.planMappings).some((planId) => typeof planId !== "string")) return false;
  }
  return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
