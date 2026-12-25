// One shared Postgres client, tuned for Supabase's transaction pooler (port 6543):
//   prepare: false     the pooler hands out a different server connection per
//                      transaction, so named prepared statements cannot be relied on
//   max_pipeline: 1    Supavisor can hang when several queries are pipelined on one
//                      connection (postgres.js README, "Connection poolers"). I hit this:
//                      three queries in a Promise.all froze the whole pool.
//   query_timeout      a backstop, so a silent pooler fails one query instead of
//                      freezing every request behind it
// Table names are unqualified: the app's database role has search_path set to "ndr".
import postgres from "postgres";
import { config } from "./config";

const globalForDb = globalThis as unknown as { __ndrSql?: ReturnType<typeof postgres> };

export function sql() {
  globalForDb.__ndrSql ??= postgres(config.databaseUrl, {
    prepare: false,
    max_pipeline: 1,
    query_timeout: 20,
    max: 5,
    idle_timeout: 20,
    connect_timeout: 10,
    ssl: "require",
  });
  return globalForDb.__ndrSql;
}

export type Sql = ReturnType<typeof postgres>;
