import {
  env,
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { beforeEach, afterEach, describe, it, expect, vi, type MockInstance } from "vitest";
import worker from "../src/index";
import { createPrisma } from "../src/db";

const ORIGIN = "https://app.example";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";

// @prisma/adapter-d1 talks to the D1 binding directly (not via fetch), so
// spying on global fetch only affects the worker's outbound calls to Google.
let fetchSpy: MockInstance<typeof fetch>;
let outboundUrls: string[];

beforeEach(() => {
  outboundUrls = [];
  // Default: any un-mocked outbound request is a test failure.
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : (input as Request).url;
    outboundUrls.push(url);
    throw new Error(`Unexpected outbound fetch to ${url}`);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Dispatch a request to the Worker and wait for ctx work (e.g. $disconnect). */
async function dispatch(req: Request): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(req, env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** The full Set-Cookie header string for a given cookie name (with attributes). */
function rawSetCookie(res: Response, name: string): string | undefined {
  return res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
}

/** A cookie's decoded value from a response's Set-Cookie headers. */
function cookieValue(res: Response, name: string): string | undefined {
  const raw = rawSetCookie(res, name);
  if (!raw) return undefined;
  const m = raw.match(new RegExp(`^${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : undefined;
}

/**
 * Stub Google's token + userinfo endpoints. Each handler is overridable so
 * tests can simulate failures or unverified emails.
 */
function mockGoogle(handlers: {
  token?: () => Response;
  userinfo?: () => Response;
}) {
  fetchSpy.mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : (input as Request).url;
    outboundUrls.push(url);
    if (url.startsWith(TOKEN_URL)) {
      return (handlers.token ?? (() => json({ access_token: "fake-access-token" })))();
    }
    if (url.startsWith(USERINFO_URL)) {
      if (handlers.userinfo) return handlers.userinfo();
      throw new Error("userinfo not mocked");
    }
    throw new Error(`Unexpected outbound fetch to ${url}`);
  });
}

/** Drive /auth/login and return the issued state value. */
async function startLogin(): Promise<string> {
  const res = await dispatch(new Request(`${ORIGIN}/auth/login`));
  expect(res.status).toBe(302);
  const state = cookieValue(res, "oauth_state");
  expect(state).toBeTruthy();
  return state!;
}

/** Send the callback for a given state with a matching state cookie. */
async function callback(state: string): Promise<Response> {
  return dispatch(
    new Request(`${ORIGIN}/auth/callback?code=auth-code&state=${state}`, {
      headers: { Cookie: `oauth_state=${state}` },
    }),
  );
}

/** Run the full successful login dance, returning the session cookie value. */
async function login(profile: {
  sub: string;
  email: string;
  name?: string;
  picture?: string;
}): Promise<string> {
  const state = await startLogin();
  mockGoogle({ userinfo: () => json({ email_verified: true, ...profile }) });
  const res = await callback(state);
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe("/");
  // Both Google endpoints were actually contacted.
  expect(outboundUrls.some((u) => u.startsWith(TOKEN_URL))).toBe(true);
  expect(outboundUrls.some((u) => u.startsWith(USERINFO_URL))).toBe(true);
  const session = cookieValue(res, "session");
  expect(session).toBeTruthy();
  return session!;
}

describe("home page", () => {
  it("shows the login page when signed out", async () => {
    const res = await dispatch(new Request(`${ORIGIN}/`));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.text()).toContain("Sign in with Google");
  });

  it("treats an unknown session cookie as signed out (Prisma->D1 read)", async () => {
    const res = await dispatch(
      new Request(`${ORIGIN}/`, { headers: { Cookie: "session=does-not-exist" } }),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Sign in with Google");
  });

  it("treats an expired session as signed out and deletes the row", async () => {
    const prisma = createPrisma(env);
    const user = await prisma.user.create({
      data: { googleId: "expired-user", email: "expired@example.com" },
    });
    const expired = await prisma.session.create({
      data: { userId: user.id, expiresAt: new Date(Date.now() - 1000) },
    });

    const res = await dispatch(
      new Request(`${ORIGIN}/`, { headers: { Cookie: `session=${expired.id}` } }),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Sign in with Google");

    // Expired session was lazily cleaned up.
    const gone = await prisma.session.findUnique({ where: { id: expired.id } });
    expect(gone).toBeNull();
  });
});

describe("GET /auth/login", () => {
  it("redirects to Google with the right params and a state cookie", async () => {
    const res = await dispatch(new Request(`${ORIGIN}/auth/login`));
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("Location")!);
    expect(loc.origin + loc.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(loc.searchParams.get("client_id")).toBe(env.GOOGLE_CLIENT_ID);
    expect(loc.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/auth/callback`);
    expect(loc.searchParams.get("response_type")).toBe("code");
    expect(loc.searchParams.get("scope")).toBe("openid email profile");
    const state = cookieValue(res, "oauth_state");
    expect(loc.searchParams.get("state")).toBe(state);
  });
});

describe("OAuth callback", () => {
  it("provisions a user in D1, starts a session, sets a hardened cookie", async () => {
    const state = await startLogin();
    mockGoogle({
      userinfo: () =>
        json({
          email_verified: true,
          sub: "google-alice",
          email: "alice@example.com",
          name: "Alice",
          picture: "https://img.example/alice.png",
        }),
    });
    const res = await callback(state);
    expect(res.status).toBe(302);

    const session = cookieValue(res, "session")!;
    // Session cookie is hardened at the call site, not just in the unit test.
    const raw = rawSetCookie(res, "session")!;
    expect(raw).toContain("HttpOnly");
    expect(raw).toContain("Secure");
    expect(raw).toContain("SameSite=Lax");
    expect(raw).toContain(`Max-Age=${60 * 60 * 24 * 7}`);
    // The one-time state cookie is cleared.
    expect(rawSetCookie(res, "oauth_state")).toContain("Max-Age=0");

    // The user really landed in D1 (verified through Prisma, the prod path).
    const prisma = createPrisma(env);
    const user = await prisma.user.findUnique({ where: { googleId: "google-alice" } });
    expect(user).not.toBeNull();
    expect(user!.email).toBe("alice@example.com");
    expect(user!.name).toBe("Alice");

    const dbSession = await prisma.session.findUnique({ where: { id: session } });
    expect(dbSession?.userId).toBe(user!.id);

    // And the dashboard renders for the session cookie.
    const home = await dispatch(
      new Request(`${ORIGIN}/`, { headers: { Cookie: `session=${session}` } }),
    );
    expect(home.status).toBe(200);
    const body = await home.text();
    expect(body).toContain("Hi, Alice");
    expect(body).toContain("alice@example.com");
  });

  it("rejects a mismatched state (CSRF protection) without calling Google", async () => {
    const res = await dispatch(
      new Request(`${ORIGIN}/auth/callback?code=c&state=attacker`, {
        headers: { Cookie: "oauth_state=real-state" },
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("Invalid OAuth state");
    expect(outboundUrls).toHaveLength(0);
  });

  it("surfaces a Google error param without calling Google", async () => {
    const res = await dispatch(new Request(`${ORIGIN}/auth/callback?error=access_denied`));
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("access_denied");
    expect(outboundUrls).toHaveLength(0);
  });

  it("rejects an unverified Google email with 403 and provisions nothing", async () => {
    const state = await startLogin();
    mockGoogle({
      userinfo: () =>
        json({ email_verified: false, sub: "google-evil", email: "victim@example.com" }),
    });
    const res = await callback(state);
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("not verified");
    expect(rawSetCookie(res, "session")).toBeUndefined();

    const prisma = createPrisma(env);
    const user = await prisma.user.findUnique({ where: { googleId: "google-evil" } });
    expect(user).toBeNull();
  });

  it("maps a Google token failure to a generic 500 without leaking details", async () => {
    const state = await startLogin();
    mockGoogle({
      token: () => new Response("invalid_grant: super secret internal detail", { status: 400 }),
    });
    const res = await callback(state);
    expect(res.status).toBe(500);
    const body = await res.text();
    expect(body).toContain("Something went wrong");
    expect(body).not.toContain("super secret internal detail");
    expect(body).not.toContain("invalid_grant");
  });

  it("upserts on repeat login: updates the profile, no duplicate row", async () => {
    await login({ sub: "google-bob", email: "bob@example.com", name: "Bob" });
    await login({ sub: "google-bob", email: "bob@example.com", name: "Bob Renamed" });

    const prisma = createPrisma(env);
    const users = await prisma.user.findMany({ where: { googleId: "google-bob" } });
    expect(users).toHaveLength(1);
    expect(users[0].name).toBe("Bob Renamed");
  });
});

describe("POST /auth/logout", () => {
  it("deletes the session and clears the cookie (303 See Other)", async () => {
    const session = await login({ sub: "google-carol", email: "carol@example.com" });

    const res = await dispatch(
      new Request(`${ORIGIN}/auth/logout`, {
        method: "POST",
        headers: { Cookie: `session=${session}` },
      }),
    );
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/");
    expect(rawSetCookie(res, "session")).toContain("Max-Age=0");

    const prisma = createPrisma(env);
    const gone = await prisma.session.findUnique({ where: { id: session } });
    expect(gone).toBeNull();
  });
});
