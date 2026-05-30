# cloudflare-prisma-googleoauth

A minimal **Cloudflare Workers** demo that combines:

- **[Prisma ORM 7](https://www.prisma.io/)** with the official **[`@prisma/adapter-d1`](https://www.npmjs.com/package/@prisma/adapter-d1)** driver adapter
- **[Cloudflare D1](https://developers.cloudflare.com/d1/)** as the database (serverless SQLite at the edge)
- **Google OAuth 2.0** sign-in (Authorization Code flow) implemented directly against Google's endpoints
- Server-side, DB-backed sessions via an `httpOnly` cookie

**No JavaScript framework** — just the Web `fetch` handler, a tiny hand-rolled router, and plain HTML. Everything is TypeScript.

## How Prisma supports Cloudflare (the current approach)

Prisma's Cloudflare story has matured a lot. This project uses the **latest, stable** setup (Prisma `7.8`):

- The schema uses the new **`prisma-client` generator** with **`runtime = "cloudflare"`**, which emits an edge-compatible client. The old `previewFeatures = ["driverAdapters"]` flag is **no longer required**.
- At runtime the Worker talks to D1 through the **`PrismaD1` driver adapter** — Prisma's query engine runs in the Worker and issues queries over your D1 binding.
- Configuration lives in **`prisma.config.ts`** (Prisma 7 moved settings out of `schema.prisma`).
- ⚠️ **D1 has no interactive transactions**, so Prisma's transactions are run as individual statements on D1. This demo avoids multi-statement transactions accordingly.

```
Worker (fetch handler)
  └── PrismaClient (runtime = "cloudflare")
        └── PrismaD1 adapter  ──►  env.DB  (D1 binding)
```

## Project layout

```
prisma/
  schema.prisma          # User + Session models; prisma-client generator, runtime=cloudflare
  migrations/0001_init.sql# SQL generated via `prisma migrate diff`, applied to D1 by wrangler
prisma.config.ts         # Prisma 7 config (schema path, migrations dir, CLI datasource)
src/
  index.ts               # Router: /, /auth/login, /auth/callback, /auth/logout
  db.ts                  # createPrisma(env) -> PrismaClient backed by PrismaD1
  google.ts              # buildAuthUrl / exchangeCode / fetchProfile
  session.ts             # upsertUser / createSession / getSessionUser / destroySession
  cookies.ts             # parse/serialize cookies (no deps)
  views.ts               # login / dashboard / error HTML
  env.ts                 # Env binding types
wrangler.jsonc           # D1 binding + vars
```

## Prerequisites

- Node.js 18+
- A Cloudflare account (`npx wrangler login`)
- A Google Cloud OAuth 2.0 **Web application** client
  (create at <https://console.cloud.google.com/apis/credentials>)

## Setup

### 1. Install

```bash
npm install
```

### 2. Create the D1 database

```bash
npx wrangler d1 create prisma-googleoauth-db
```

Copy the printed `database_id` into `wrangler.jsonc` (replace `__YOUR_D1_DATABASE_ID__`).

### 3. Generate the Prisma client + migration

```bash
cp .env.example .env          # CLI-only SQLite URL, never used at runtime
npm run prisma:generate       # generates src/generated/prisma
npm run db:diff               # (re)writes prisma/migrations/0001_init.sql from the schema
```

### 4. Apply the migration to D1

```bash
npm run db:apply:local        # local dev D1 (under .wrangler/)
npm run db:apply:remote       # production D1
```

### 5. Configure Google OAuth

In the Google Cloud console, add **Authorized redirect URIs**:

- Local: `http://localhost:8787/auth/callback`
- Production: `https://<your-worker>.workers.dev/auth/callback`

**Local dev** — copy `.dev.vars.example` to `.dev.vars` and fill in:

```ini
GOOGLE_CLIENT_ID="...apps.googleusercontent.com"
GOOGLE_CLIENT_SECRET="..."
```

**Production** — set the client id (public) in `wrangler.jsonc` `vars`, and the secret separately:

```bash
npx wrangler secret put GOOGLE_CLIENT_SECRET
```

### 6. Run

```bash
npm run dev        # http://localhost:8787
# ...
npm run deploy     # ship to Cloudflare
```

## Auth flow

1. `GET /auth/login` — generate a random `state`, store it in a short-lived cookie, redirect to Google.
2. `GET /auth/callback` — verify `state` (CSRF), exchange the `code` for an access token, fetch the profile from Google's OpenID userinfo endpoint, and require `email_verified === true` (else 403).
3. `upsertUser` provisions/updates a `User` row in D1 — **keyed on the Google `sub`** (`googleId`), the stable identifier Google recommends; email is treated as mutable profile data. `createSession` writes a `Session` row and sets the session id in an `httpOnly`, `Secure`, `SameSite=Lax` cookie.
4. `GET /` reads the session from D1 and renders the dashboard; `POST /auth/logout` deletes the session and **303**-redirects home. All responses are sent `Cache-Control: no-store`, and unexpected errors return a generic 500 (details are logged, never shown).

## Testing

The goal is **high confidence that the real stack works** — not mocked Prisma, not a fake DB. Tests run with [`@cloudflare/vitest-pool-workers`](https://developers.cloudflare.com/workers/testing/vitest-integration/), which executes them **inside the actual Workers runtime (`workerd` via Miniflare)** against a **real, isolated, in-memory D1** database. So every test exercises the same `Prisma → @prisma/adapter-d1 → D1` path as production.

```bash
npm test          # run once
npm run test:watch
```

How it's wired:

- **`vitest.config.ts`** — the `cloudflareTest()` plugin loads the production `wrangler.jsonc`, binds a fresh D1 as `DB`, and injects test-only Google credentials. `readD1Migrations()` parses `prisma/migrations` into individual statements.
- **`test/apply-migrations.ts`** — a setup file that runs `applyD1Migrations(env.DB, env.TEST_MIGRATIONS)`, so each test file starts from the real schema. Storage is **isolated per test file**.
- **Google is mocked at the network boundary** — `vi.spyOn(globalThis, "fetch")` intercepts the token + userinfo calls (the dedicated `fetchMock` was removed in `vitest-pool-workers` 0.16, so we mock `fetch` directly). Any *un-mocked* outbound request throws, so a stray network call fails the test.

What's covered (`test/auth.spec.ts`, `test/unit.spec.ts`):

| Area | Assertion |
| --- | --- |
| Home | Login page when signed out; unknown session → signed out; `Cache-Control: no-store` |
| Expired session | Stale session treated as signed out **and the row is lazily deleted** |
| `/auth/login` | 302 to Google with correct `client_id` / `redirect_uri` / `scope` / `state`, matching `state` cookie |
| OAuth callback | End-to-end: code→token→userinfo→**user row written to D1**→session row→dashboard renders |
| Cookie hardening | Session `Set-Cookie` carries `HttpOnly; Secure; SameSite=Lax; Max-Age`; `state` cleared |
| CSRF | Mismatched `state` → 400, **and Google is never called** |
| Error param | `?error=access_denied` → 400 without an outbound call |
| `email_verified=false` | Rejected with 403, **no user provisioned** |
| Upstream failure | Google token error → generic **500 that leaks no internal detail** |
| Upsert | Repeat login updates the profile and creates **no duplicate** user |
| Logout | **303** redirect, session row deleted from D1, cookie cleared |
| Unit | Cookie parse/serialize, `buildAuthUrl` params |

CI runs the whole regime (`typecheck` + `test`) on every push/PR via `.github/workflows/ci.yml`.

## npm scripts

| Script | Purpose |
| --- | --- |
| `npm test` / `npm run test:watch` | Run the Vitest + Workers-pool suite |
| `npm run dev` | Local Worker via `wrangler dev` |
| `npm run deploy` | Deploy to Cloudflare |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run prisma:generate` | Generate the edge Prisma client |
| `npm run db:diff` | Regenerate `0001_init.sql` from the schema |
| `npm run db:apply:local` / `:remote` | Apply migrations to D1 |

## References

- [Guide: Prisma ORM with Cloudflare D1](https://www.prisma.io/docs/guides/cloudflare-d1)
- [Cloudflare D1 + Prisma tutorial](https://developers.cloudflare.com/d1/tutorials/d1-and-prisma-orm/)
- [`@prisma/adapter-d1`](https://www.npmjs.com/package/@prisma/adapter-d1)
- [Deploy Prisma to Cloudflare Workers](https://www.prisma.io/docs/orm/prisma-client/deployment/edge/deploy-to-cloudflare)
