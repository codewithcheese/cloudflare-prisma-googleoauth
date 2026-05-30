import { PrismaClient } from "./generated/prisma/client";
import { PrismaD1 } from "@prisma/adapter-d1";
import type { Env } from "./env";

/**
 * Build a request-scoped PrismaClient backed by the Cloudflare D1 driver adapter.
 *
 * A fresh client is created per request (Workers are stateless across requests),
 * and the caller is responsible for `ctx.waitUntil(prisma.$disconnect())` to
 * release resources promptly.
 */
export function createPrisma(env: Env): PrismaClient {
  const adapter = new PrismaD1(env.DB);
  return new PrismaClient({ adapter });
}
