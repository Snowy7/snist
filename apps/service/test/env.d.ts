import type { D1Migration } from "cloudflare:test";

declare global {
  namespace Cloudflare {
    // Declaration merging requires an interface here.
    // eslint-disable-next-line @typescript-eslint/consistent-type-definitions
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

export {};
