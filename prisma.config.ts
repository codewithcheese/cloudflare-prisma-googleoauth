import "dotenv/config";
import { defineConfig } from "prisma/config";

// Prisma 7 moved configuration out of schema.prisma and into this file.
// This URL points at a local SQLite file used only by the Prisma CLI
// (e.g. `prisma migrate diff`, `prisma generate`); at runtime the Worker
// talks to D1 via the driver adapter, so it is never used in production.
// The fallback keeps `prisma generate` (run on postinstall) working even
// when no .env is present, e.g. on a fresh clone in CI.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: process.env.DATABASE_URL ?? "file:./prisma/db.sqlite",
  },
});
