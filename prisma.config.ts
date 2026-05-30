import "dotenv/config";
import { defineConfig, env } from "prisma/config";

// Prisma 7 moved configuration out of schema.prisma and into this file.
// DATABASE_URL points at a local SQLite file used only by the Prisma CLI
// (e.g. `prisma migrate diff`); at runtime the Worker talks to D1 via the
// driver adapter, so this URL is never used in production.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: env("DATABASE_URL"),
  },
});
