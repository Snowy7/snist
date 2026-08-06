#!/usr/bin/env node

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { platform } from "node:os";
import { basename, extname, resolve } from "node:path";
import { Command } from "commander";
import { SnistApi } from "./api.js";
import { readConfig, writeConfig } from "./config.js";
import { projectContext } from "./git.js";

const program = new Command();

program
  .name("snist")
  .description("Publish versioned HTML plans to snist.dev")
  .version("0.2.0")
  .option("--api-url <url>", "Snist service URL", process.env.SNIST_API_URL);

program.command("upload")
  .description("Upload an HTML plan")
  .argument("<file>", "HTML file to publish")
  .option("-d, --description <description>", "Short label shown in the dashboard")
  .option("--plan <plan-id>", "Publish a new version of a specific plan")
  .option("--new", "Create a new plan instead of updating the local mapping")
  .option("--json", "Print machine-readable JSON")
  .action(async (file: string, options: { description?: string; json?: boolean; new?: boolean; plan?: string }) => {
    if (options.new && options.plan) throw new Error("Use either `--new` or `--plan`, not both.");
    const config = await readConfig();
    const apiUrl = selectedApiUrl(config);
    const apiKey = process.env.SNIST_API_KEY ?? config.apiKey;
    if (!apiKey) throw new Error("Not authenticated. Run `snist auth login` or `snist auth set <key>` first.");

    const absoluteFile = resolve(file);
    const html = Uint8Array.from(await readFile(absoluteFile)).buffer;
    const context = projectContext(absoluteFile);
    const planId = options.new ? undefined : options.plan ?? config.planMappings?.[context.mappingKey];
    const result = await new SnistApi(apiUrl, apiKey).upload(html, {
      ...(options.description !== undefined ? { description: options.description } : {}),
      git: context.git,
      ...(planId ? { planId } : {}),
    });

    await writeConfig({
      ...config,
      apiUrl,
      planMappings: { ...config.planMappings, [context.mappingKey]: result.plan.id },
    });

    if (options.json) {
      process.stdout.write(`${JSON.stringify(result)}\n`);
      return;
    }
    console.log(`${planId ? "Published" : "Created"} ${result.plan.publicUrl}`);
    console.log(`Version  ${result.version.version}`);
    console.log(`Pinned   ${result.version.publicUrl}`);
  });

program.command("list")
  .description("List plans owned by the current account")
  .option("--json", "Print machine-readable JSON")
  .action(async (options: { json?: boolean }) => {
    const config = await readConfig();
    const apiKey = process.env.SNIST_API_KEY ?? config.apiKey;
    if (!apiKey) throw new Error("Not authenticated. Run `snist auth login` first.");
    const plans = await new SnistApi(selectedApiUrl(config), apiKey).list();
    if (options.json) {
      process.stdout.write(`${JSON.stringify(plans)}\n`);
      return;
    }
    if (plans.length === 0) {
      console.log("No plans published yet.");
      return;
    }
    for (const plan of plans) {
      console.log(`${plan.id}  v${plan.latestVersion}  ${plan.description ?? "Untitled plan"}`);
      console.log(`  ${plan.publicUrl}  ${new Date(plan.updatedAt).toLocaleString()}`);
    }
  });

const media = program.command("media").description("Publish PR images and videos");

media.command("upload")
  .description("Upload media and print PR-ready Markdown")
  .argument("<file>", "Image or video file to publish")
  .option("--alt <text>", "Accessible label used in the Markdown snippet")
  .option("--json", "Print machine-readable JSON")
  .action(async (file: string, options: { alt?: string; json?: boolean }) => {
    const config = await readConfig();
    const apiUrl = selectedApiUrl(config);
    const apiKey = process.env.SNIST_API_KEY ?? config.apiKey;
    if (!apiKey) throw new Error("Not authenticated. Run `snist auth login` or `snist auth set <key>` first.");

    const absoluteFile = resolve(file);
    const fileName = basename(absoluteFile);
    const contentType = mediaContentType(fileName);
    const bytes = Uint8Array.from(await readFile(absoluteFile)).buffer;
    const result = await new SnistApi(apiUrl, apiKey).uploadMedia(bytes, { contentType, fileName });
    const requestedAlt = nonEmpty(options.alt?.trim());
    const alt = markdownLabel(requestedAlt ?? basename(fileName, extname(fileName)));
    const markdown = result.asset.kind === "image"
      ? `![${alt}](${result.asset.rawUrl})`
      : `[![Watch ${alt}](${requiredPosterUrl(result.asset.posterUrl)})](${result.asset.publicUrl})`;

    if (options.json) {
      process.stdout.write(`${JSON.stringify({ ...result, markdown })}\n`);
      return;
    }
    console.log(`Uploaded  ${result.asset.publicUrl}`);
    if (result.asset.kind === "video") console.log(`Raw       ${result.asset.rawUrl}`);
    console.log("Markdown");
    console.log(markdown);
  });

const auth = program.command("auth").description("Manage CLI authentication");

auth.command("set")
  .description("Store an API key")
  .argument("<api-key>")
  .action(async (apiKey: string) => {
    if (apiKey.length < 20) throw new Error("That API key is too short.");
    const config = await readConfig();
    const apiUrl = selectedApiUrl(config);
    const me = await new SnistApi(apiUrl, apiKey).me();
    await writeConfig({ ...config, apiUrl, apiKey });
    console.log(`Authenticated as ${me.account.name}.`);
  });

auth.command("login")
  .description("Authorize this CLI in your browser")
  .action(async () => {
    const config = await readConfig();
    const apiUrl = selectedApiUrl(config);
    const api = new SnistApi(apiUrl);
    const authorization = await api.startDeviceAuth();
    console.log(`Open ${authorization.verificationUrl}`);
    console.log(`Confirm code: ${authorization.userCode}`);
    if (openBrowser(authorization.verificationUrl)) console.log("Opened your browser.");

    while (Date.now() < new Date(authorization.expiresAt).getTime()) {
      await delay(authorization.intervalSeconds * 1000);
      const result = await api.pollDeviceAuth(authorization.deviceCode);
      if (result.status === "pending") continue;
      if (result.status === "expired") throw new Error("CLI authorization expired. Run the command again.");
      await writeConfig({ ...config, apiUrl, apiKey: result.apiKey });
      console.log("CLI authorized successfully.");
      return;
    }
    throw new Error("CLI authorization expired. Run the command again.");
  });

auth.command("status")
  .description("Show the current authentication status")
  .action(async () => {
    const config = await readConfig();
    const apiKey = process.env.SNIST_API_KEY ?? config.apiKey;
    if (!apiKey) {
      console.log("Not authenticated.");
      return;
    }
    const me = await new SnistApi(selectedApiUrl(config), apiKey).me();
    console.log(`Authenticated as ${me.account.name}.`);
  });

auth.command("logout")
  .description("Remove the locally stored API key")
  .action(async () => {
    const config = await readConfig();
    const remaining = { ...config };
    delete remaining.apiKey;
    await writeConfig(remaining);
    console.log("Local credentials removed.");
  });

program.parseAsync().catch((error: unknown) => {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});

function selectedApiUrl(config: { apiUrl?: string }): string {
  const cliValue = program.opts<{ apiUrl?: string }>().apiUrl;
  return (cliValue ?? config.apiUrl ?? "https://snist.dev").replace(/\/+$/u, "");
}

function openBrowser(url: string): boolean {
  const command = platform() === "darwin" ? "open" : platform() === "win32" ? "cmd" : "xdg-open";
  const args = platform() === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
}

function mediaContentType(fileName: string): string {
  switch (extname(fileName).toLowerCase()) {
    case ".png": return "image/png";
    case ".jpg":
    case ".jpeg": return "image/jpeg";
    case ".gif": return "image/gif";
    case ".webp": return "image/webp";
    case ".mp4":
    case ".m4v": return "video/mp4";
    case ".mov": return "video/quicktime";
    case ".webm": return "video/webm";
    default: throw new Error("Unsupported media type. Use PNG, JPEG, GIF, WebP, MP4, MOV, or WebM.");
  }
}

function markdownLabel(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
}

function requiredPosterUrl(value: string | null): string {
  if (!value) throw new Error("Snist did not return a video poster URL.");
  return value;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value && value.length > 0 ? value : undefined;
}
