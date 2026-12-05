/**
 * @file security-hardening.test.ts
 * @description Phase 3 security regression suite verifying constant-time secret
 *              comparison, constant-time password checks, distributed rate limits,
 *              SSRF/private-IP blocking, Postgres TLS defaults, and HTTP security
 *              headers across `next.config.ts` and API routes.
 *
 * @responsibilities
 * - Verify `verifyConstantTimeSecret` and `verifyBearerSecret` handle length mismatches cleanly.
 * - Verify `verifyPasswordConstantTime` works on stored hashes and null hashes cleanly.
 * - Verify `isPrivateOrReservedHostname` / `validateCareerPageUrl` / `isHostAllowedForSession` reject SSRF hosts and embedded credentials.
 * - Assert `pg-pool.ts`, `next.config.ts`, and `api/cron/jarvis/route.ts` contain hardened TLS, CSP/HSTS headers, and constant-time checks.
 *
 * @dependencies
 * - node:test, node:assert/strict, node:fs, node:path
 * - src/server/auth/*
 * - src/server/net/ssrf-guard
 * - src/server/jarvis/jobs/domain-policy
 * - src/server/jarvis/browser/navigation-policy
 *
 * @usedBy
 * - `pnpm test` CI suite
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  hashPassword,
  verifyPasswordConstantTime,
} from "../src/server/auth/password";
import { checkDistributedRateLimit } from "../src/server/auth/rate-limit";
import {
  verifyBearerSecret,
  verifyConstantTimeSecret,
} from "../src/server/auth/timing-safe";
import { isHostAllowedForSession } from "../src/server/jarvis/browser/navigation-policy";
import { validateCareerPageUrl } from "../src/server/jarvis/jobs/domain-policy";
import { isPrivateOrReservedHostname } from "../src/server/net/ssrf-guard";

const REPO_ROOT = process.cwd();

describe("JARVIS Security Hardening Suite", () => {
  it("verifies secrets and Bearer headers in constant time", () => {
    assert.equal(verifyConstantTimeSecret("abc123", "abc123"), true);
    assert.equal(verifyConstantTimeSecret("abc123", "abc1234"), false);
    assert.equal(verifyConstantTimeSecret("", ""), false);
    assert.equal(verifyBearerSecret("Bearer secret-tok", "secret-tok"), true);
    assert.equal(verifyBearerSecret("Basic secret-tok", "secret-tok"), false);
  });

  it("verifies passwords with constant-time fallback on missing hashes", async () => {
    const hash = await hashPassword("Sup3rS3cure#Pass");
    assert.equal(
      await verifyPasswordConstantTime("Sup3rS3cure#Pass", hash),
      true,
    );
    assert.equal(await verifyPasswordConstantTime("wrong", hash), false);
    assert.equal(await verifyPasswordConstantTime("anything", null), false);
  });

  it("enforces login rate limiting cleanly even without Redis", async () => {
    const key = `test-limit:${Date.now()}`;
    const r1 = await checkDistributedRateLimit(key, 2, 60_000);
    const r2 = await checkDistributedRateLimit(key, 2, 60_000);
    const r3 = await checkDistributedRateLimit(key, 2, 60_000);
    assert.equal(r1.allowed, true);
    assert.equal(r2.allowed, true);
    assert.equal(r3.allowed, false);
  });

  it("blocks SSRF private/loopback/metadata IPs, embedded creds, and non-HTTPS browser sessions", () => {
    for (const host of [
      "127.0.0.1",
      "localhost",
      "169.254.169.254",
      "10.0.0.5",
      "172.16.4.2",
      "192.168.1.10",
      "[::1]",
      "0x7f000001",
      "2130706433",
      "service.internal",
    ]) {
      assert.equal(
        isPrivateOrReservedHostname(host),
        true,
        `Expected private/reserved host blocked: ${host}`,
      );
    }

    assert.equal(
      validateCareerPageUrl("http://169.254.169.254/latest/meta-data").allowed,
      false,
    );
    assert.equal(
      validateCareerPageUrl("https://user:pass@boards.greenhouse.io/acme")
        .allowed,
      false,
    );
    assert.equal(
      isHostAllowedForSession("http://boards.greenhouse.io/acme", [
        "greenhouse.io",
      ]),
      false,
    );
    assert.equal(
      isHostAllowedForSession("https://boards.greenhouse.io/acme", [
        "greenhouse.io",
      ]),
      true,
    );
  });

  it("enforces verified Postgres TLS defaults, cron timingSafeEqual, and Next security headers", () => {
    const pgPool = fs.readFileSync(
      path.join(REPO_ROOT, "src/server/db/pg-pool.ts"),
      "utf8",
    );
    assert.match(pgPool, /rejectUnauthorized:\s*!allowInsecureLocalSsl/);
    assert.match(pgPool, /NODE_ENV\s*!==\s*"production"/);

    const cronRoute = fs.readFileSync(
      path.join(REPO_ROOT, "src/app/api/cron/jarvis/route.ts"),
      "utf8",
    );
    assert.match(cronRoute, /verifyBearerSecret/);
    assert.ok(!cronRoute.includes("bearerToken !== expectedSecret"));

    const nextConfig = fs.readFileSync(
      path.join(REPO_ROOT, "next.config.ts"),
      "utf8",
    );
    for (const header of [
      "X-Content-Type-Options",
      "Referrer-Policy",
      "Permissions-Policy",
      "Strict-Transport-Security",
      "Content-Security-Policy",
    ]) {
      assert.ok(nextConfig.includes(header), `Missing header ${header}`);
    }
  });
});
