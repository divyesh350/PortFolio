import { Pool, type PoolConfig } from "pg";

function shouldUseSsl(connectionString: string): boolean {
  return (
    connectionString.includes("neon.tech") ||
    connectionString.includes("sslmode=require") ||
    connectionString.includes("ssl=true")
  );
}

export function createPgPool(connectionString: string): Pool {
  const config: PoolConfig = {
    connectionString,
    max: process.env.VERCEL ? 5 : 20,
  };

  if (shouldUseSsl(connectionString)) {
    config.ssl = { rejectUnauthorized: false };
  }

  return new Pool(config);
}