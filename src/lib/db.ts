// One shared Postgres client. `prepare: false` is required by Supabase's transaction
// pooler; a small pool is right for serverless, where many instances may run at once.
// Table names are unqualified: the app's database role has search_path set to "ndr".
import postgres from "postgres";
import { config } from "./config";

const globalForDb = globalThis as unknown as { __ndrSql?: ReturnType<typeof postgres> };

export function sql() {
  globalForDb.__ndrSql ??= postgres(config.databaseUrl, {
    prepare: false,
    max: 4,
    idle_timeout: 20,
    connect_timeout: 10,
    ssl: "require",
  });
  return globalForDb.__ndrSql;
}

export type Sql = ReturnType<typeof postgres>;
