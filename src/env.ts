/// Bindings and variables available to the Worker at runtime.
/// `DB` comes from the wrangler `d1_databases` binding; the Google credentials
/// come from `vars` / secrets (`.dev.vars` locally).
export interface Env {
  DB: D1Database;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
}
