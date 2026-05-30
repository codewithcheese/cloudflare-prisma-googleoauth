import type { PrismaClient, User } from "./generated/prisma/client";
import type { GoogleProfile } from "./google";

export const SESSION_COOKIE = "session";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

/**
 * Find an existing user by their Google id or create one, keeping profile
 * fields fresh on each login.
 *
 * Note: D1 has no interactive transactions, so we use Prisma's `upsert`
 * (a single statement) rather than read-then-write.
 */
export async function upsertUser(
  prisma: PrismaClient,
  profile: GoogleProfile,
): Promise<User> {
  return prisma.user.upsert({
    where: { googleId: profile.sub },
    create: {
      googleId: profile.sub,
      email: profile.email,
      name: profile.name ?? null,
      picture: profile.picture ?? null,
    },
    update: {
      email: profile.email,
      name: profile.name ?? null,
      picture: profile.picture ?? null,
    },
  });
}

/** Create a session row and return its id (used as the cookie value). */
export async function createSession(
  prisma: PrismaClient,
  userId: string,
): Promise<string> {
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000);
  const session = await prisma.session.create({
    data: { userId, expiresAt },
  });
  return session.id;
}

/** Resolve the user for a session id, or null if missing/expired. */
export async function getSessionUser(
  prisma: PrismaClient,
  sessionId: string | undefined,
): Promise<User | null> {
  if (!sessionId) return null;
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: { user: true },
  });
  if (!session) return null;
  if (session.expiresAt.getTime() < Date.now()) {
    // Lazily clean up expired sessions.
    await prisma.session.delete({ where: { id: session.id } }).catch(() => {});
    return null;
  }
  return session.user;
}

/** Delete a session (logout). Safe to call with an unknown id. */
export async function destroySession(
  prisma: PrismaClient,
  sessionId: string | undefined,
): Promise<void> {
  if (!sessionId) return;
  await prisma.session.delete({ where: { id: sessionId } }).catch(() => {});
}
