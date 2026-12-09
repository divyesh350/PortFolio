/**
 * @file jarvis-inngest-keys.test.ts
 * @description Unit tests for Inngest credential management (AES-256-GCM encrypted ProviderSecret,
 *              DB-first resolution, masked status, test probe, dev-mode normalization, and cache invalidation).
 *
 * @responsibilities
 * - Verify DB secrets override `.env` fallback and clear restores fallback cleanly.
 * - Verify `INNGEST_DEV` validation/normalization (`0`, `1`, `true`, `false`, blank, HTTP/HTTPS URL, invalid rejection).
 * - Verify masked/sanitized `getInngestSettingsStatus` (database vs environment vs missing) never exposes sensitive plaintext.
 * - Verify `applyInngestConfigToClient` updates both `setEnvVars` and `client.options` so `InngestCommHandler` stays pinned to DB keys.
 * - Verify `testInngestConnection` handles Cloud 200, Cloud 401, missing key, and Dev Mode URL targets.
 * - Verify `resolveInngestConfigCached` + `invalidateInngestConfigCache` across save/clear operations.
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { encryptSecret } from "../src/server/crypto/provider-encryption";
import {
  applyInngestConfigToClient,
  clearInngestCredentials,
  getInngestConfigFingerprint,
  getInngestSettingsStatus,
  INNGEST_ENV_MAP,
  invalidateInngestConfigCache,
  normalizeInngestDevValue,
  resolveInngestConfig,
  resolveInngestConfigCached,
  saveInngestCredentials,
  testInngestConnection,
  type InngestSecretStore,
  type OptionalInngestPrismaClient,
} from "../src/server/jarvis/jobs/inngest-secret-service";

const TEST_AUTH_SECRET = "jarvis-v6-inngest-test-secret-minimum-32-chars";

const ENV_KEYS = [
  "AUTH_SECRET",
  "INNGEST_EVENT_KEY",
  "INNGEST_SIGNING_KEY",
  "INNGEST_SIGNING_KEY_FALLBACK",
  "INNGEST_DEV",
] as const;

type EnvSnapshot = Record<(typeof ENV_KEYS)[number], string | undefined>;

function captureEnv(): EnvSnapshot {
  return {
    AUTH_SECRET: process.env.AUTH_SECRET,
    INNGEST_EVENT_KEY: process.env.INNGEST_EVENT_KEY,
    INNGEST_SIGNING_KEY: process.env.INNGEST_SIGNING_KEY,
    INNGEST_SIGNING_KEY_FALLBACK: process.env.INNGEST_SIGNING_KEY_FALLBACK,
    INNGEST_DEV: process.env.INNGEST_DEV,
  };
}

function restoreEnv(snapshot: EnvSnapshot): void {
  for (const key of ENV_KEYS) {
    if (snapshot[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = snapshot[key];
    }
  }
}

function clearInngestEnv(): void {
  delete process.env.INNGEST_EVENT_KEY;
  delete process.env.INNGEST_SIGNING_KEY;
  delete process.env.INNGEST_SIGNING_KEY_FALLBACK;
  delete process.env.INNGEST_DEV;
}

function buildMockPrisma(initialEntries: Record<string, string> = {}): {
  prisma: OptionalInngestPrismaClient;
  records: Array<{
    provider: string;
    ciphertext: string;
    iv: string;
    authTag: string;
    lastFour: string | null;
    updatedAt: Date | null;
  }>;
} {
  const records = Object.entries(initialEntries).map(
    ([provider, plaintext]) => {
      const enc = encryptSecret(plaintext);
      return {
        provider,
        ciphertext: enc.ciphertext,
        iv: enc.iv,
        authTag: enc.authTag,
        lastFour: enc.lastFour,
        updatedAt: new Date("2026-11-28T00:00:00.000Z"),
      };
    },
  );

  const store: InngestSecretStore = {
    async findMany({ where }) {
      if (!where?.provider?.in) return records;
      const allowed = new Set(where.provider.in);
      return records.filter((r) => allowed.has(r.provider));
    },
    async upsert({ where, update, create }) {
      const w = where as {
        provider?: string;
        tenantId_provider?: { provider?: string };
      };
      const prov = w.provider ?? w.tenantId_provider?.provider ?? "";
      const idx = records.findIndex((r) => r.provider === prov);
      if (idx >= 0) {
        records[idx] = {
          ...records[idx],
          ...(update as Record<string, unknown>),
        } as (typeof records)[number];
        return records[idx];
      }
      const next = {
        ...(create as Record<string, unknown>),
        updatedAt: new Date(),
      } as (typeof records)[number];
      records.push(next);
      return next;
    },
    async deleteMany({ where }) {
      const toDelete = new Set(where.provider.in);
      let count = 0;
      for (let i = records.length - 1; i >= 0; i--) {
        const rec = records[i];
        if (rec && toDelete.has(rec.provider)) {
          records.splice(i, 1);
          count++;
        }
      }
      return { count };
    },
  };

  return { prisma: { providerSecret: store }, records };
}

function makeStubClient(): {
  _env: Record<string, string | undefined>;
  options: Record<string, unknown>;
  setEnvVars(vars?: Record<string, string | undefined>): void;
} {
  return {
    _env: {},
    options: { id: "jarvis-command-deck" },
    setEnvVars(vars = {}) {
      this._env = { ...this._env, ...vars };
    },
  };
}

describe("JARVIS Inngest Credentials & Single-Deploy Key Management", () => {
  let rootEnv: EnvSnapshot;

  before(() => {
    rootEnv = captureEnv();
    process.env.AUTH_SECRET = TEST_AUTH_SECRET;
  });

  after(() => {
    invalidateInngestConfigCache();
    restoreEnv(rootEnv);
  });

  afterEach(() => {
    invalidateInngestConfigCache();
    restoreEnv(rootEnv);
    process.env.AUTH_SECRET = TEST_AUTH_SECRET;
  });

  it("resolveInngestConfig prioritizes encrypted DB secrets over .env fallback", async () => {
    process.env.INNGEST_EVENT_KEY = "env-event-key-0000";
    process.env.INNGEST_SIGNING_KEY = "signkey-prod-env000000";
    process.env.INNGEST_DEV = "0";

    const { prisma } = buildMockPrisma({
      inngest_event_key: "db-event-key-abcdefgh",
      inngest_signing_key: "signkey-prod-db12345678",
      inngest_signing_key_fallback: "signkey-prod-fallback99",
    });

    const cfg = await resolveInngestConfig(prisma);
    assert.equal(cfg.eventKey, "db-event-key-abcdefgh");
    assert.equal(cfg.signingKey, "signkey-prod-db12345678");
    assert.equal(cfg.signingKeyFallback, "signkey-prod-fallback99");
    assert.equal(cfg.isDevMode, false);
    assert.equal(cfg.canSend, true);
    assert.equal(cfg.canVerifyCallbacks, true);
    assert.equal(cfg.configured, true);
  });

  it("resolveInngestConfig falls back to .env when DB has no rows and supports INNGEST_DEV=1", async () => {
    process.env.INNGEST_EVENT_KEY = "env-only-event-key";
    delete process.env.INNGEST_SIGNING_KEY;
    delete process.env.INNGEST_DEV;

    const envOnly = await resolveInngestConfig(null);
    assert.equal(envOnly.eventKey, "env-only-event-key");
    assert.equal(envOnly.signingKey, null);
    assert.equal(envOnly.canSend, true);
    assert.equal(envOnly.configured, false);

    clearInngestEnv();
    process.env.INNGEST_DEV = "1";
    const devCfg = await resolveInngestConfig(null);
    assert.equal(devCfg.isDevMode, true);
    assert.equal(devCfg.canSend, true);
    assert.equal(devCfg.canVerifyCallbacks, true);
    assert.equal(devCfg.configured, true);
  });

  it("normalizeInngestDevValue handles booleans, URLs, blanks, and invalid inputs", () => {
    assert.equal(normalizeInngestDevValue(""), "");
    assert.equal(normalizeInngestDevValue("  0 "), "0");
    assert.equal(normalizeInngestDevValue("FALSE"), "false");
    assert.equal(normalizeInngestDevValue("1"), "1");
    assert.equal(normalizeInngestDevValue("TRUE"), "true");
    assert.equal(
      normalizeInngestDevValue("http://127.0.0.1:8288/"),
      "http://127.0.0.1:8288",
    );
    assert.equal(
      normalizeInngestDevValue("https://dev.example.com"),
      "https://dev.example.com",
    );
    assert.throws(() => normalizeInngestDevValue("random-garbage"), {
      message: /must be '0', '1', or an http\(s\):\/\/ Dev Server URL/i,
    });
  });

  it("getInngestSettingsStatus masks sensitive secrets and never returns ciphertext/plaintext keys", async () => {
    clearInngestEnv();
    process.env.INNGEST_DEV = "0";
    const eventPlain = "evt-AbCdEf1234567890GhIj";
    const { prisma } = buildMockPrisma({ inngest_event_key: eventPlain });

    const status = await getInngestSettingsStatus(prisma);
    assert.equal(status.fields.inngest_event_key.source, "database");
    assert.equal(status.fields.inngest_event_key.lastFour, "GhIj");
    assert.equal(status.fields.inngest_event_key.displayValue, null);
    assert.ok(status.fields.inngest_event_key.updatedAt instanceof Date);

    assert.equal(status.fields.inngest_signing_key.source, "missing");
    assert.equal(status.fields.inngest_dev.source, "environment");
    assert.equal(status.fields.inngest_dev.displayValue, "0");
    assert.equal(status.configured, false);
    assert.equal(status.canSend, true);
  });

  it("saveInngestCredentials and clearInngestCredentials encrypt, persist, and restore env fallback", async () => {
    clearInngestEnv();
    process.env.INNGEST_EVENT_KEY = "env-fallback-event-9999";
    const { prisma, records } = buildMockPrisma();

    const saved = await saveInngestCredentials(
      {
        inngest_event_key: "saved-db-event-key-XYZ1",
        inngest_signing_key: "signkey-prod-savedkey123",
        inngest_dev: "0",
      },
      prisma,
    );

    assert.equal(records.length, 3);
    assert.equal(saved.fields.inngest_event_key.source, "database");
    assert.equal(saved.fields.inngest_event_key.lastFour, "XYZ1");
    assert.equal(saved.fields.inngest_signing_key.source, "database");
    assert.equal(saved.fields.inngest_dev.displayValue, "0");
    assert.equal(saved.configured, true);

    const afterSingleClear = await clearInngestCredentials(
      "inngest_event_key",
      prisma,
    );
    assert.equal(
      afterSingleClear.fields.inngest_event_key.source,
      "environment",
    );
    assert.equal(afterSingleClear.fields.inngest_event_key.lastFour, "9999");
    assert.equal(
      afterSingleClear.fields.inngest_signing_key.source,
      "database",
    );

    const afterAllClear = await clearInngestCredentials(undefined, prisma);
    assert.equal(records.length, 0);
    assert.equal(afterAllClear.fields.inngest_signing_key.source, "missing");
  });

  it("applyInngestConfigToClient sets both env vars and client.options so DB beats stale .env", () => {
    const client = makeStubClient();
    applyInngestConfigToClient(client, {
      eventKey: "db-event-key",
      signingKey: "signkey-prod-db",
      signingKeyFallback: "signkey-prod-prev",
      inngestDev: "https://tunnel.example.com",
      isDevMode: true,
      canSend: true,
      canVerifyCallbacks: true,
      configured: true,
    });

    assert.equal(
      client._env[INNGEST_ENV_MAP.inngest_event_key],
      "db-event-key",
    );
    assert.equal(
      client._env[INNGEST_ENV_MAP.inngest_signing_key],
      "signkey-prod-db",
    );
    assert.equal(client.options.eventKey, "db-event-key");
    assert.equal(client.options.signingKey, "signkey-prod-db");
    assert.equal(client.options.signingKeyFallback, "signkey-prod-prev");
    assert.equal(client.options.isDev, true);
    assert.equal(client.options.baseUrl, "https://tunnel.example.com");

    // Simulate clearing all keys
    applyInngestConfigToClient(client, {
      eventKey: null,
      signingKey: null,
      signingKeyFallback: null,
      inngestDev: null,
      isDevMode: false,
      canSend: false,
      canVerifyCallbacks: false,
      configured: false,
    });
    assert.equal(client._env[INNGEST_ENV_MAP.inngest_event_key], undefined);
    assert.equal(client.options.eventKey, undefined);
    assert.equal(client.options.signingKey, undefined);
    assert.equal(client.options.isDev, undefined);
    assert.equal(client.options.baseUrl, undefined);
  });

  it("getInngestConfigFingerprint changes cleanly when keys or mode change", () => {
    const base = {
      eventKey: "k1",
      signingKey: "s1",
      signingKeyFallback: null,
      inngestDev: "0",
      isDevMode: false,
      canSend: true,
      canVerifyCallbacks: true,
      configured: true,
    };
    const same = { ...base };
    const rotated = { ...base, signingKey: "s2" };
    assert.equal(
      getInngestConfigFingerprint(base),
      getInngestConfigFingerprint(same),
    );
    assert.notEqual(
      getInngestConfigFingerprint(base),
      getInngestConfigFingerprint(rotated),
    );
  });

  it("resolveInngestConfigCached caches within TTL and invalidateInngestConfigCache clears it", async () => {
    clearInngestEnv();
    process.env.INNGEST_EVENT_KEY = "first-cached-key";
    const first = await resolveInngestConfigCached();
    assert.equal(first.eventKey, "first-cached-key");

    // Without invalidation, changing env stays cached within 60s
    process.env.INNGEST_EVENT_KEY = "second-key-after-edit";
    const stillCached = await resolveInngestConfigCached();
    assert.equal(stillCached.eventKey, "first-cached-key");

    // Invalidation forces fresh resolution
    invalidateInngestConfigCache();
    const fresh = await resolveInngestConfigCached();
    assert.equal(fresh.eventKey, "second-key-after-edit");
  });

  it("testInngestConnection handles Cloud 200, missing Event Key, Dev URL routing, and HTTP 401", async () => {
    clearInngestEnv();

    // Missing event key fails fast before network
    const missing = await testInngestConnection({ prismaOverride: null });
    assert.equal(missing.ok, false);
    assert.equal(missing.mode, "cloud");
    assert.match(missing.error ?? "", /Event Key is missing/i);

    // Cloud 200 with configOverride
    let capturedUrl = "";
    const okCloud = await testInngestConnection({
      prismaOverride: null,
      configOverride: {
        eventKey: "test-event-key-12345",
        signingKey: "signkey-prod-abc",
      },
      fetchImpl: async (url) => {
        capturedUrl = String(url);
        return new Response(JSON.stringify({ ids: ["evt_1"] }), {
          status: 200,
        });
      },
    });
    assert.equal(okCloud.ok, true);
    assert.equal(okCloud.mode, "cloud");
    assert.equal(okCloud.hasSigningKey, true);
    assert.deepEqual(okCloud.eventIds, ["evt_1"]);
    assert.equal(capturedUrl, "https://inn.gs/e/test-event-key-12345");

    // Dev server URL mode without event key uses local placeholder cleanly
    let devUrl = "";
    const okDev = await testInngestConnection({
      prismaOverride: null,
      configOverride: { inngestDev: "http://127.0.0.1:8288" },
      fetchImpl: async (url) => {
        devUrl = String(url);
        return new Response(JSON.stringify({ ids: ["dev_1"] }), {
          status: 200,
        });
      },
    });
    assert.equal(okDev.ok, true);
    assert.equal(okDev.mode, "dev");
    assert.equal(devUrl, "http://127.0.0.1:8288/e/local");

    // 401 failure surfaces clear error message
    const failed401 = await testInngestConnection({
      prismaOverride: null,
      configOverride: { eventKey: "bad-event-key" },
      fetchImpl: async () => new Response("Unauthorized", { status: 401 }),
    });
    assert.equal(failed401.ok, false);
    assert.match(failed401.error ?? "", /HTTP 401/);
  });
});
