/**
 * Normalize Neon / Postgres URLs for pg v8+ (avoids sslmode deprecation warning).
 */
export function normalizeDatabaseUrl(connectionString: string): string {
  try {
    const url = new URL(connectionString.replace(/^postgresql:/i, "http:"));

    const sslmode = url.searchParams.get("sslmode");
    if (
      sslmode === "require" ||
      sslmode === "prefer" ||
      sslmode === "verify-ca"
    ) {
      url.searchParams.set("sslmode", "verify-full");
    } else if (!sslmode && connectionString.includes("neon.tech")) {
      url.searchParams.set("sslmode", "verify-full");
    }

    const normalized = url.toString().replace(/^http:/i, "postgresql:");
    return normalized;
  } catch {
    return connectionString;
  }
}
