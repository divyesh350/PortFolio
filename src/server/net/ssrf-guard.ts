/**
 * @file ssrf-guard.ts
 * @description Server-Side Request Forgery (SSRF) guards validating external URLs,
 *              blocking embedded credentials, loopback, link-local metadata endpoints
 *              (`169.254.169.254`), and private RFC1918 / IPv6 ULA hostnames.
 *
 * @responsibilities
 * - Detect private, loopback, link-local, or reserved hostnames & IP literals.
 * - Validate external HTTP/HTTPS URLs cleanly without allowing credential smuggling.
 *
 * @dependencies
 * - node:net: isIP
 *
 * @usedBy
 * - src/server/jarvis/jobs/domain-policy.ts
 * - src/server/jarvis/browser/navigation-policy.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { isIP } from "node:net";

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number(n));
  if (
    parts.length !== 4 ||
    parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  return false;
}

function isPrivateIPv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, "");
  if (ip === "::" || ip === "::1") return true;
  if (ip.startsWith("fe80:")) return true; // link-local
  if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // ULA fc00::/7
  if (ip.startsWith("::ffff:")) {
    const mappedV4 = ip.slice(7);
    if (isIP(mappedV4) === 4) return isPrivateIPv4(mappedV4);
  }
  return false;
}

/**
 * Returns true if the hostname points to loopback, RFC1918, metadata, or internal `.local`/`.internal` targets.
 */
export function isPrivateOrReservedHostname(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/\.$/, "");
  if (!host) return true;

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  const unwrapped = host.replace(/^\[|\]$/g, "");
  const ipVersion = isIP(unwrapped);
  if (ipVersion === 4) {
    return isPrivateIPv4(unwrapped);
  }
  if (ipVersion === 6) {
    return isPrivateIPv6(unwrapped);
  }

  // Reject integer/hex IPv4 aliases like 2130706433 or 0x7f000001
  if (/^(0x[0-9a-f]+|\d+)$/i.test(unwrapped)) {
    return true;
  }

  return false;
}

/**
 * Parses and validates an external HTTP(S) URL against SSRF and credential smuggling.
 */
export function validateExternalHttpUrl(
  rawUrl: string,
  options?: { requireHttps?: boolean },
): { ok: true; url: URL } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: "Invalid URL syntax" };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: "Embedded URL credentials are forbidden" };
  }

  const allowedProtocols = options?.requireHttps
    ? ["https:"]
    : ["https:", "http:"];
  if (!allowedProtocols.includes(parsed.protocol)) {
    return {
      ok: false,
      reason: `Unsupported URL scheme: ${parsed.protocol}`,
    };
  }

  if (isPrivateOrReservedHostname(parsed.hostname)) {
    return {
      ok: false,
      reason: `Private or reserved hostnames (${parsed.hostname}) are forbidden.`,
    };
  }

  return { ok: true, url: parsed };
}
