import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { dirname, relative, resolve } from "node:path";
import type { GitProvenance } from "@snist/contracts";

export type ProjectContext = {
  git: GitProvenance | null;
  mappingKey: string;
};

export function projectContext(filePath: string): ProjectContext {
  const absoluteFile = resolve(filePath);
  const cwd = dirname(absoluteFile);
  const root = git(cwd, ["rev-parse", "--show-toplevel"]);
  const remote = git(cwd, ["config", "--get", "remote.origin.url"]);
  const identity = root ? `${remote ?? root}:${relative(root, absoluteFile)}` : absoluteFile;

  if (!root) return { git: null, mappingKey: digest(identity) };

  const branch = git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const commit = git(cwd, ["rev-parse", "HEAD"]);
  const subject = git(cwd, ["log", "-1", "--pretty=%s"]);
  const status = git(cwd, ["status", "--porcelain"]);
  const provenance: GitProvenance = {};
  if (branch) provenance.branch = branch;
  if (commit) provenance.commit = commit;
  if (remote) provenance.remote = remote;
  if (subject) provenance.subject = subject;
  provenance.dirty = Boolean(status);
  return { git: provenance, mappingKey: digest(identity) };
}

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
