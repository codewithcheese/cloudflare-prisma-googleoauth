import type { User } from "./generated/prisma/client";

/** Escape untrusted strings before interpolating into HTML. */
function esc(s: string | null | undefined): string {
  if (!s) return "";
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const SHELL = (title: string, body: string) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)}</title>
  <style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100dvh; display: grid; place-items: center;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(120% 120% at 50% 0%, #1e293b 0%, #0f172a 60%);
      color: #e2e8f0;
    }
    .card {
      width: min(420px, 92vw); padding: 2.5rem 2rem; border-radius: 16px;
      background: rgba(30, 41, 59, 0.7); border: 1px solid rgba(148, 163, 184, 0.2);
      box-shadow: 0 20px 60px rgba(0,0,0,0.45); text-align: center;
      backdrop-filter: blur(6px);
    }
    h1 { margin: 0 0 .25rem; font-size: 1.5rem; }
    p { color: #94a3b8; margin: .25rem 0 1.5rem; line-height: 1.5; }
    .avatar { width: 84px; height: 84px; border-radius: 50%; object-fit: cover;
      border: 2px solid rgba(148,163,184,.4); margin-bottom: 1rem; }
    .btn {
      display: inline-flex; align-items: center; gap: .6rem; cursor: pointer;
      padding: .7rem 1.2rem; border-radius: 10px; border: 1px solid rgba(148,163,184,.25);
      background: #fff; color: #1f2937; font-weight: 600; text-decoration: none;
      font-size: .95rem; transition: transform .06s ease;
    }
    .btn:active { transform: translateY(1px); }
    .btn.secondary { background: transparent; color: #e2e8f0; }
    .meta { margin-top: 1.25rem; font-size: .8rem; color: #64748b; word-break: break-all; }
    form { margin: 0; }
    .g { width: 18px; height: 18px; }
    .tag { display:inline-block; font-size:.7rem; letter-spacing:.08em; text-transform:uppercase;
      color:#38bdf8; border:1px solid rgba(56,189,248,.35); border-radius:999px; padding:.15rem .6rem; margin-bottom:1rem;}
  </style>
</head>
<body>
  <main class="card">${body}</main>
</body>
</html>`;

const GOOGLE_ICON = `<svg class="g" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;

/** Logged-out landing page with the "Sign in with Google" button. */
export function loginPage(): string {
  return SHELL(
    "Sign in",
    `<span class="tag">Cloudflare &middot; Prisma &middot; D1</span>
     <h1>Welcome 👋</h1>
     <p>A demo Worker using Prisma ORM on Cloudflare D1 with Google sign-in.</p>
     <a class="btn" href="/auth/login">${GOOGLE_ICON}<span>Sign in with Google</span></a>`,
  );
}

/** Logged-in dashboard showing the user provisioned in D1. */
export function dashboardPage(user: User): string {
  const avatar = user.picture
    ? `<img class="avatar" src="${esc(user.picture)}" alt="" referrerpolicy="no-referrer" />`
    : "";
  return SHELL(
    "Dashboard",
    `${avatar}
     <h1>Hi, ${esc(user.name ?? user.email)}</h1>
     <p>You're signed in. This record lives in your Cloudflare D1 database,
        managed through Prisma ORM.</p>
     <form method="post" action="/auth/logout">
       <button class="btn secondary" type="submit">Sign out</button>
     </form>
     <div class="meta">
       <div>id: ${esc(user.id)}</div>
       <div>email: ${esc(user.email)}</div>
       <div>joined: ${esc(user.createdAt.toISOString())}</div>
     </div>`,
  );
}

/** Generic error page. */
export function errorPage(message: string): string {
  return SHELL(
    "Error",
    `<h1>Something went wrong</h1>
     <p>${esc(message)}</p>
     <a class="btn secondary" href="/">Back to start</a>`,
  );
}
