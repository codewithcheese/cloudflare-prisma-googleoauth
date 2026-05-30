import type { Env } from "./env";
import { createPrisma } from "./db";
import { buildAuthUrl, exchangeCode, fetchProfile } from "./google";
import {
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  createSession,
  destroySession,
  getSessionUser,
  upsertUser,
} from "./session";
import { parseCookies, serializeCookie, expireCookie } from "./cookies";
import { dashboardPage, errorPage, loginPage } from "./views";

const STATE_COOKIE = "oauth_state";
const CALLBACK_PATH = "/auth/callback";

function html(body: string, init: ResponseInit = {}): Response {
  return new Response(body, {
    ...init,
    headers: { "Content-Type": "text/html; charset=utf-8", ...init.headers },
  });
}

function redirect(location: string, headers: HeadersInit = {}, status = 302): Response {
  return new Response(null, { status, headers: { Location: location, ...headers } });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const cookies = parseCookies(request.headers.get("Cookie"));
    const prisma = createPrisma(env);
    // Release the D1-backed client when the response is done, and mark every
    // response uncacheable so authenticated pages and auth redirects (which
    // carry Set-Cookie) are never stored by browsers or intermediaries.
    const done = (res: Response) => {
      ctx.waitUntil(prisma.$disconnect());
      res.headers.set("Cache-Control", "no-store");
      return res;
    };

    try {
      // --- Home: dashboard if signed in, otherwise the login page. ---
      if (url.pathname === "/" && request.method === "GET") {
        const user = await getSessionUser(prisma, cookies[SESSION_COOKIE]);
        return done(html(user ? dashboardPage(user) : loginPage()));
      }

      // --- Start OAuth: stash a CSRF state cookie, bounce to Google. ---
      if (url.pathname === "/auth/login" && request.method === "GET") {
        const state = crypto.randomUUID();
        const authUrl = buildAuthUrl({
          clientId: env.GOOGLE_CLIENT_ID,
          redirectUri: url.origin + CALLBACK_PATH,
          state,
        });
        return done(
          redirect(authUrl, {
            "Set-Cookie": serializeCookie(STATE_COOKIE, state, { maxAge: 600, sameSite: "Lax" }),
          }),
        );
      }

      // --- OAuth callback: verify state, exchange code, provision user, set session. ---
      if (url.pathname === CALLBACK_PATH && request.method === "GET") {
        const error = url.searchParams.get("error");
        if (error) return done(html(errorPage(`Google returned: ${error}`), { status: 400 }));

        const code = url.searchParams.get("code");
        const state = url.searchParams.get("state");
        if (!code || !state) {
          return done(html(errorPage("Missing code or state."), { status: 400 }));
        }
        if (state !== cookies[STATE_COOKIE]) {
          return done(html(errorPage("Invalid OAuth state. Please try again."), { status: 400 }));
        }

        const accessToken = await exchangeCode({
          code,
          clientId: env.GOOGLE_CLIENT_ID,
          clientSecret: env.GOOGLE_CLIENT_SECRET,
          redirectUri: url.origin + CALLBACK_PATH,
        });
        const profile = await fetchProfile(accessToken);
        // Identity is the Google `sub`; only trust the email if Google says it
        // is verified (per Google's Sign-In guidance).
        if (!profile.email || profile.email_verified !== true) {
          return done(
            html(errorPage("Your Google email address is not verified."), { status: 403 }),
          );
        }

        const user = await upsertUser(prisma, profile);
        const sessionId = await createSession(prisma, user.id);

        const headers = new Headers();
        headers.append(
          "Set-Cookie",
          serializeCookie(SESSION_COOKIE, sessionId, { maxAge: SESSION_TTL_SECONDS }),
        );
        headers.append("Set-Cookie", expireCookie(STATE_COOKIE)); // one-time use
        headers.set("Location", "/");
        return done(new Response(null, { status: 302, headers }));
      }

      // --- Logout: destroy the session and clear the cookie. ---
      // 303 See Other so the browser follows the redirect with GET, not POST.
      if (url.pathname === "/auth/logout" && request.method === "POST") {
        await destroySession(prisma, cookies[SESSION_COOKIE]);
        return done(
          redirect("/", { "Set-Cookie": expireCookie(SESSION_COOKIE) }, 303),
        );
      }

      return done(html(errorPage("Not found"), { status: 404 }));
    } catch (err) {
      // Log the real cause server-side; never leak internal/Google error text.
      console.error(err);
      return done(
        html(errorPage("Something went wrong. Please try again."), { status: 500 }),
      );
    }
  },
} satisfies ExportedHandler<Env>;
