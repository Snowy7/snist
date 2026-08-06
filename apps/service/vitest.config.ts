import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

const currentDirectory = dirname(fileURLToPath(import.meta.url));
process.env.BOOTSTRAP_API_KEY = "snist_test_bootstrap_key_1234567890";
process.env.BETTER_AUTH_SECRET = "snist_test_better_auth_secret_at_least_32_characters";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          BETTER_AUTH_SECRET: "snist_test_better_auth_secret_at_least_32_characters",
          BOOTSTRAP_API_KEY: "snist_test_bootstrap_key_1234567890",
          TEST_MIGRATIONS: await readD1Migrations(join(currentDirectory, "migrations")),
        },
      },
    })),
  ],
  test: {
    setupFiles: ["./test/setup.ts"],
  },
});
