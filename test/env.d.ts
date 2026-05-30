/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from "cloudflare:test";

// `import { env } from "cloudflare:test"` is typed as `Cloudflare.Env`.
// Augment it with our bindings + the test-only migrations binding so tests
// (and the worker we hand `env` to) are fully typed.
declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      TEST_MIGRATIONS: D1Migration[];
      GOOGLE_CLIENT_ID: string;
      GOOGLE_CLIENT_SECRET: string;
    }
  }
}

export {};
