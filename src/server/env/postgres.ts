import { parseEnv } from "@neon/env";

import neonConfig from "../../../neon";

/**
 * Lazily parses Neon database URLs only when runtime/migration URLs are requested,
 * keeping database-free CI unit test imports working without DATABASE_URL set.
 */
function getNeonPostgresEnv() {
  return parseEnv(neonConfig, ["DATABASE_URL", "DATABASE_URL_UNPOOLED"]);
}

export function getRuntimeDatabaseUrl(): string {
  return process.env.DATABASE_URL ?? getNeonPostgresEnv().postgres.databaseUrl;
}

export function getMigrationDatabaseUrl(): string {
  return (
    process.env.DIRECT_DATABASE_URL ??
    process.env.DATABASE_URL_UNPOOLED ??
    getNeonPostgresEnv().postgres.databaseUrlUnpooled ??
    getRuntimeDatabaseUrl()
  );
}
