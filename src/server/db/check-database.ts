import { createPgPool } from "@/server/db/pg-pool";
import { getRuntimeDatabaseUrl } from "@/server/env/postgres";

const CHECK_TIMEOUT_MS = 8_000;

function isReachabilityError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }

  const code =
    "code" in error && typeof error.code === "string" ? error.code : "";
  if (code === "P1001" || code === "ENOTFOUND" || code === "ETIMEDOUT") {
    return true;
  }

  const message =
    "message" in error && typeof error.message === "string"
      ? error.message
      : "";
  return (
    message.includes("Can't reach database server") ||
    message.includes("DatabaseNotReachable") ||
    message.includes("getaddrinfo ENOTFOUND")
  );
}

/** Quick pooled ping; returns false on DNS/network/auth errors without throwing. */
export async function isDatabaseReachable(): Promise<boolean> {
  const connectionString = getRuntimeDatabaseUrl();
  if (!connectionString) {
    return false;
  }

  const pool = createPgPool(connectionString, { max: 1 });
  const timer = setTimeout(() => {
    void pool.end().catch(() => undefined);
  }, CHECK_TIMEOUT_MS + 500);

  try {
    await Promise.race([
      pool.query("SELECT 1"),
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("ETIMEDOUT")), CHECK_TIMEOUT_MS);
      }),
    ]);
    return true;
  } catch (error) {
    if (isReachabilityError(error)) {
      return false;
    }
    return false;
  } finally {
    clearTimeout(timer);
    await pool.end().catch(() => undefined);
  }
}

export function formatDatabaseUnavailableReason(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = error.code;
    if (code === "ENOTFOUND") {
      return "DNS could not resolve the database host (try another DNS resolver or run `neon deploy`).";
    }
    if (code === "P1001") {
      return "Database host unreachable (Neon asleep, network, or wrong DATABASE_URL).";
    }
  }

  return "Database unavailable; using static fallback content.";
}
