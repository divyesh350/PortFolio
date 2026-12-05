import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { createPgPool } from "@/server/db/pg-pool";
import { getRuntimeDatabaseUrl } from "@/server/env/postgres";

declare global {
  var prismaGlobal: PrismaClient | undefined;
}

function createPrismaClient(): PrismaClient {
  const connectionString = getRuntimeDatabaseUrl();

  if (!connectionString) {
    throw new Error(
      "DATABASE_URL is not set (run `neon deploy` to pull Neon variables)",
    );
  }

  const pool = createPgPool(connectionString);
  const adapter = new PrismaPg(pool);

  return new PrismaClient({ adapter });
}

export function getPrisma(): PrismaClient {
  if (!globalThis.prismaGlobal) {
    globalThis.prismaGlobal = createPrismaClient();
  }

  return globalThis.prismaGlobal;
}

/**
 * Detects Prisma P2021/P2022 missing table or column errors when a deployment
 * runs ahead of pending additive Postgres migrations.
 */
export function isPrismaMissingSchemaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  if (code === "P2021" || code === "P2022") return true;
  const message =
    err instanceof Error
      ? err.message
      : String((err as { message?: unknown }).message ?? "");
  return /does not exist in the current database|column .* does not exist|table .* does not exist/i.test(
    message,
  );
}
