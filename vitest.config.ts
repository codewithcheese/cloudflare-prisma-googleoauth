import path from "node:path";
import {
  cloudflareTest,
  readD1Migrations,
} from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

// Tests run inside the real Workers runtime (workerd via Miniflare), so they
// exercise the same Prisma + @prisma/adapter-d1 + D1 stack as production —
// against a fresh, isolated, in-memory D1 database per test file.
export default defineConfig({
  plugins: [
    cloudflareTest(async () => {
      // Read the same migrations wrangler applies in dev/prod; readD1Migrations
      // splits each .sql file into individual statements for applyD1Migrations.
      const migrations = await readD1Migrations(
        path.join(__dirname, "prisma/migrations"),
      );

      return {
        // Reuse the production wrangler config (main entry, compat flags, etc.).
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          // A clean, local in-memory D1 for tests bound as `DB`.
          d1Databases: ["DB"],
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Test credentials only — outbound Google calls are intercepted
            // with fetchMock, so these are never sent anywhere.
            GOOGLE_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
            GOOGLE_CLIENT_SECRET: "test-client-secret",
          },
        },
      };
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
  },
});
