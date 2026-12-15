/**
 * @file local-dev-host.ts
 * @description Detects the local dev server so sign-in stays on admin email
 *              and password instead of Google OAuth.
 */

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export function isLoopbackHost(hostHeader: string | null | undefined): boolean {
  const raw = (hostHeader ?? "").split(",")[0]?.trim().toLowerCase() ?? "";
  if (!raw) return false;

  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    const host = end === -1 ? raw : raw.slice(1, end);
    return LOOPBACK_HOSTS.has(host);
  }

  const host = raw.split(":")[0] ?? "";
  return LOOPBACK_HOSTS.has(host);
}

/** `pnpm dev` and loopback hosts use ADMIN_EMAIL / ADMIN_PASSWORD. */
export function prefersLocalPasswordLogin(
  hostHeader: string | null | undefined,
): boolean {
  if (process.env.NODE_ENV !== "production") return true;
  return isLoopbackHost(hostHeader);
}
