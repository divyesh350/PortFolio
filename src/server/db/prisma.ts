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
