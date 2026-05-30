import {
  env,
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { beforeEach, afterEach, describe, it, expect, vi, type MockInstance } from "vitest";
import worker from "../src/index";
import { createPrisma } from "../src/db";

const ORIGIN = "https://app.example";

// @prisma/adapter-d1 talks to the D1 binding directly (not via fetch), so
// spying on global fetch only affects the worker's outbound calls to Google.
let fetchSpy: MockInstance<typeof fetch>;

beforeEach(() => {
  // Default: any un-mocked outbound request is a test failure.
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : (input as Request).url;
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

/** Read a single cookie's value out of a response's Set-Cookie headers. */
function cookieValue(res: Response, name: string): string | undefined {
  for (const c of res.headers.getSetCookie()) {
    const m = c.match(new RegExp(`^${name}=([^;]*)`));
    if (m) return decodeURIComponent(m[1]);
  }
  return undefined;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** Stub Google's token + userinfo endpoints for one successful login. */
function mockGoogle(profile: {
  sub: string;
  email: string;
  name?: string;
  picture?: string;
}) {
  fetchSpy.mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : (input as Request).url;
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      return json({ access_token: "fake-access-token", token_type: "Bearer", expires_in: 3600 });
    }
    if (url.startsWith("https://openidconnect.googleapis.com/v1/userinfo")) {
      return json({ email_verified: true, ...profile });
    }
    throw new Error(`Unexpected outbound fetch to ${url}`);
  });
}

/** Run the full login dance and return the resulting session cookie value. */
async function login(profile: {
  sub: string;
  email: string;
  name?: string;
  picture?: string;
}): Promise<string> {
  fetchSpy.mockClear(); // reset call count so repeat logins assert independently
  // 1. /auth/login issues a state cookie + redirect to Google (no outbound call).
  const loginRes = await dispatch(new Request(`${ORIGIN}/auth/login`));
  expect(loginRes.status).toBe(302);
  const state = cookieValue(loginRes, "oauth_state");
  expect(state).toBeTruthy();

  // 2. Google redirects back to our callback with code + matching state.
  mockGoogle(profile);
  const cbRes = await dispatch(
    new Request(`${ORIGIN}/auth/callback?code=auth-code&state=${state}`, {
      headers: { Cookie: `oauth_state=${state}` },
    }),
  );
  expect(cbRes.status).toBe(302);
  expect(cbRes.headers.get("Location")).toBe("/");
  // Both Google endpoints were hit.
  expect(fetchSpy).toHaveBeenCalledTimes(2);
  const session = cookieValue(cbRes, "session");
  expect(session).toBeTruthy();
  return session!;
}

describe("home page", () => {
  it("shows the login page when signed out", async () => {
    const res = await dispatch(new Request(`${ORIGIN}/`));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Sign in with Google");
  });

  it("treats an unknown session cookie as signed out (Prisma->D1 read)", async () => {
    const res = await dispatch(
      new Request(`${ORIGIN}/`, { headers: { Cookie: "session=does-not-exist" } }),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Sign in with Google");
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
    const state = cookieValue(res, "oauth_state");
    expect(loc.searchParams.get("state")).toBe(state);
  });
});

describe("OAuth callback", () => {
  it("provisions a user in D1 and starts a session", async () => {
    const session = await login({
      sub: "google-alice",
      email: "alice@example.com",
      name: "Alice",
      picture: "https://img.example/alice.png",
    });

    // The user really landed in D1 (verified through Prisma, the prod path).
    const prisma = createPrisma(env);
    const user = await prisma.user.findUnique({
      where: { googleId: "google-alice" },
    });
    expect(user).not.toBeNull();
    expect(user!.email).toBe("alice@example.com");
    expect(user!.name).toBe("Alice");

    // The session row exists and points at that user.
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
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("surfaces a Google error param without calling Google", async () => {
    const res = await dispatch(
      new Request(`${ORIGIN}/auth/callback?error=access_denied`),
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("access_denied");
    expect(fetchSpy).not.toHaveBeenCalled();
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
  it("deletes the session and clears the cookie", async () => {
    const session = await login({ sub: "google-carol", email: "carol@example.com" });

    const res = await dispatch(
      new Request(`${ORIGIN}/auth/logout`, {
        method: "POST",
        headers: { Cookie: `session=${session}` },
      }),
    );
    expect(res.status).toBe(302);
    // Cookie cleared.
    expect(res.headers.getSetCookie().some((c) => /^session=;/.test(c))).toBe(true);

    // Session row is gone.
    const prisma = createPrisma(env);
    const gone = await prisma.session.findUnique({ where: { id: session } });
    expect(gone).toBeNull();
  });
});
