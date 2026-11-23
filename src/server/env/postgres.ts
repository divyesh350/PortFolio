import { parseEnv } from "@neon/env";

import neonConfig from "../../../neon";

/** Neon-parsed database URLs (pooled + direct) from neon.ts + `.env`. */
export const neonPostgresEnv = parseEnv(neonConfig, [
  "DATABASE_URL",
  "DATABASE_URL_UNPOOLED",
]);

export function getRuntimeDatabaseUrl(): string {
  return (
    process.env.DATABASE_URL ??
    neonPostgresEnv.postgres.databaseUrl
  );
}

export function getMigrationDatabaseUrl(): string {
  return (
    process.env.DIRECT_DATABASE_URL ??
    process.env.DATABASE_URL_UNPOOLED ??
    neonPostgresEnv.postgres.databaseUrlUnpooled ??
    getRuntimeDatabaseUrl()
  );
}