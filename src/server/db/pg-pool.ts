import { Pool, type PoolConfig } from "pg";

import { normalizeDatabaseUrl } from "@/server/db/database-url";

function shouldUseSsl(connectionString: string): boolean {
  return (
    connectionString.includes("neon.tech") ||
    connectionString.includes("sslmode=") ||
    connectionString.includes("ssl=true")
  );
}

export function createPgPool(
  connectionString: string,
  overrides: Partial<PoolConfig> = {},
): Pool {
  const normalized = normalizeDatabaseUrl(connectionString);
  const config: PoolConfig = {
    connectionString: normalized,
    max: process.env.VERCEL ? 5 : 20,
    connectionTimeoutMillis: 10_000,
    ...overrides,
  };

  // Enforce verified TLS by default; allow insecure TLS only under explicit non-prod opt-in.
  const allowInsecureLocalSsl =
    process.env.ALLOW_INSECURE_PG_SSL === "1" &&
    process.env.NODE_ENV !== "production";
  if (shouldUseSsl(normalized) && !normalized.includes("sslmode=verify-full")) {
    config.ssl = { rejectUnauthorized: !allowInsecureLocalSsl };
  }

  return new Pool(config);
}
