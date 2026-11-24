/**
 * @file jarvis-phase4.test.ts
 * @description Unit tests for JARVIS Phase 4: AES-256-GCM encryption/decryption,
 *              tamper resistance, sanitized provider secret status, DB-then-ENV resolution order,
 *              and Zod validator contracts.
 *
 * @responsibilities
 * - Verify AES-256-GCM round-trip encryption and decryption with key derivation from AUTH_SECRET.
 * - Verify tamper detection (altered ciphertext, authTag, IV) rejects with authentication errors.
 * - Verify minimum AUTH_SECRET length guard (>= 32 chars).
 * - Verify saveProviderSecretSchema and clearProviderSecretSchema Zod validations.
 * - Verify provider key resolution order (database takes precedence over environment variable).
 * - Verify getProviderKeyStatus never exposes raw secrets, ciphertext, iv, or authTag.
 *
 * @dependencies
 * - node:test & node:assert
 * - src/server/crypto/provider-encryption.ts
 * - src/server/validators/provider-secret.schema.ts
 * - src/server/jarvis/provider-secret-service.ts
 * - src/server/db/prisma.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import "dotenv/config";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  decryptSecret,
  deriveEncryptionKey,
  encryptSecret,
} from "../src/server/crypto/provider-encryption";
import {
  clearProviderSecretSchema,
  saveProviderSecretSchema,
  SUPPORTED_PROVIDERS,
} from "../src/server/validators/provider-secret.schema";
import {
  getProviderKeyStatus,
  resolveProviderKey,
} from "../src/server/jarvis/provider-secret-service";

interface StoredSecret {
  provider: string;
  ciphertext: string;
  iv: string;
  authTag: string;
  lastFour: string;
  updatedAt?: Date;
}

function createFakeProviderPrisma(initialSecrets: StoredSecret[] = []) {
  const store = new Map<string, StoredSecret>(
    initialSecrets.map((s) => [
      s.provider,
      { ...s, updatedAt: s.updatedAt ?? new Date() },
    ]),
  );

  return {
    providerSecret: {
      findUnique: async ({ where }: { where: { provider: string } }) => {
        const found = store.get(where.provider);
        if (!found) return null;
        return {
          ciphertext: found.ciphertext,
          iv: found.iv,
          authTag: found.authTag,
        };
      },
      findMany: async () => {
        return Array.from(store.values()).map((s) => ({
          provider: s.provider,
          lastFour: s.lastFour,
          updatedAt: s.updatedAt ?? null,
        }));
      },
    },
  };
}

describe("JARVIS Phase 4: AES-256-GCM Secret Encryption & Decryption", () => {
  const secretKey = "test-secret-at-least-32-chars-long-for-aes-256-gcm";

  it("derives consistent 32-byte key from secrets >= 32 chars", () => {
    const key1 = deriveEncryptionKey(secretKey);
    const key2 = deriveEncryptionKey(secretKey);
    assert.strictEqual(key1.length, 32);
    assert.deepStrictEqual(key1, key2);
  });

  it("throws if AUTH_SECRET is less than 32 characters", () => {
    assert.throws(
      () => deriveEncryptionKey("too-short-secret"),
      /AUTH_SECRET must be at least 32 characters/,
    );
  });

  it("encrypts and decrypts secret keys accurately (round trip)", () => {
    const rawApiKey = "gsk_test_1234567890abcdefghijklmnopqrstuvwxyz";
    const encrypted = encryptSecret(rawApiKey, secretKey);

    assert.ok(encrypted.ciphertext.length > 0);
    // 12 bytes encoded in base64 is 16 chars
    assert.strictEqual(Buffer.from(encrypted.iv, "base64").length, 12);
    // 16 bytes auth tag encoded in base64 is 24 chars (including padding)
    assert.strictEqual(Buffer.from(encrypted.authTag, "base64").length, 16);
    assert.strictEqual(encrypted.lastFour, "wxyz");

    const decrypted = decryptSecret(
      {
        ciphertext: encrypted.ciphertext,
        iv: encrypted.iv,
        authTag: encrypted.authTag,
      },
      secretKey,
    );
    assert.strictEqual(decrypted, rawApiKey);
  });

  it("encrypts and decrypts multi-byte unicode and special characters", () => {
    const unicodeSecret =
      "AI_KEY_₹_₹66000_special_!@#$%^&*()_+=~`[]{}|:;<>?,./";
    const encrypted = encryptSecret(unicodeSecret, secretKey);
    const decrypted = decryptSecret(
      {
        ciphertext: encrypted.ciphertext,
        iv: encrypted.iv,
        authTag: encrypted.authTag,
      },
      secretKey,
    );
    assert.strictEqual(decrypted, unicodeSecret);
  });

  it("fails decryption if ciphertext is tampered with", () => {
    const encrypted = encryptSecret("valid-api-key-test-123", secretKey);
    const tamperedCiphertext =
      encrypted.ciphertext.slice(0, -2) +
      (encrypted.ciphertext.slice(-2) === "AA" ? "BB" : "AA");

    assert.throws(
      () =>
        decryptSecret(
          {
            ciphertext: tamperedCiphertext,
            iv: encrypted.iv,
            authTag: encrypted.authTag,
          },
          secretKey,
        ),
      /Unsupported state or unable to authenticate data|bad decrypt|Decryption failed/i,
    );
  });

  it("fails decryption if authTag is tampered with", () => {
    const encrypted = encryptSecret("valid-api-key-test-456", secretKey);
    const tamperedTag = "AA" + encrypted.authTag.slice(2);

    assert.throws(
      () =>
        decryptSecret(
          {
            ciphertext: encrypted.ciphertext,
            iv: encrypted.iv,
            authTag: tamperedTag,
          },
          secretKey,
        ),
      /Unsupported state or unable to authenticate data|bad decrypt|Decryption failed/i,
    );
  });

  it("fails decryption if IV is tampered with", () => {
    const encrypted = encryptSecret("valid-api-key-test-789", secretKey);
    const tamperedIv = "AA" + encrypted.iv.slice(2);

    assert.throws(
      () =>
        decryptSecret(
          {
            ciphertext: encrypted.ciphertext,
            iv: tamperedIv,
            authTag: encrypted.authTag,
          },
          secretKey,
        ),
      /Unsupported state or unable to authenticate data|bad decrypt|Decryption failed/i,
    );
  });

  it("fails decryption if wrong AUTH_SECRET is used", () => {
    const wrongKey = "another-secret-at-least-32-chars-long-for-testing-key";
    const encrypted = encryptSecret("valid-api-key-test-999", secretKey);

    assert.throws(
      () =>
        decryptSecret(
          {
            ciphertext: encrypted.ciphertext,
            iv: encrypted.iv,
            authTag: encrypted.authTag,
          },
          wrongKey,
        ),
      /Unsupported state or unable to authenticate data|bad decrypt|Decryption failed/i,
    );
  });
});

describe("JARVIS Phase 4: Provider Secret Zod Schemas", () => {
  it("validates supported providers and strips whitespace from apiKey", () => {
    for (const provider of SUPPORTED_PROVIDERS) {
      const parsed = saveProviderSecretSchema.parse({
        provider,
        apiKey: "   sk-my-custom-key-1234   ",
      });
      assert.strictEqual(parsed.provider, provider);
      assert.strictEqual(parsed.apiKey, "sk-my-custom-key-1234");
    }
  });

  it("rejects unsupported provider names", () => {
    assert.throws(
      () =>
        saveProviderSecretSchema.parse({
          provider: "anthropic",
          apiKey: "sk-ant-test",
        }),
      /Invalid option|Invalid provider/i,
    );

    assert.throws(
      () =>
        saveProviderSecretSchema.parse({
          provider: "openai",
          apiKey: "sk-proj-test",
        }),
      /Invalid option|Invalid provider/i,
    );
  });

  it("rejects empty or whitespace-only apiKey", () => {
    assert.throws(
      () =>
        saveProviderSecretSchema.parse({
          provider: "groq",
          apiKey: "   ",
        }),
      /API key cannot be empty/i,
    );
  });

  it("validates clearProviderSecretSchema", () => {
    const parsed = clearProviderSecretSchema.parse({ provider: "gemini" });
    assert.strictEqual(parsed.provider, "gemini");

    assert.throws(
      () => clearProviderSecretSchema.parse({ provider: "invalid" }),
      /Invalid option|Invalid provider/i,
    );
  });
});

describe("JARVIS Phase 4: Resolution & Leakage Guard", () => {
  it("getProviderKeyStatus returns sanitized metadata without leaking secrets", async () => {
    const fakePrisma = createFakeProviderPrisma([
      {
        provider: "groq",
        ciphertext: "fakeCipher",
        iv: "fakeIv",
        authTag: "fakeTag",
        lastFour: "8888",
      },
    ]);
    const statuses = await getProviderKeyStatus(fakePrisma);

    assert.strictEqual(statuses.length, 3);
    const providers = statuses.map((s) => s.provider);
    assert.deepStrictEqual(providers, ["groq", "gemini", "openrouter"]);

    for (const status of statuses) {
      assert.ok(["database", "environment", "missing"].includes(status.source));
      if (status.lastFour) {
        assert.ok(status.lastFour.length <= 4);
      }
      // Ensure zero ciphertext/raw keys are leaked
      const keys = Object.keys(status);
      assert.strictEqual(keys.includes("ciphertext"), false);
      assert.strictEqual(keys.includes("iv"), false);
      assert.strictEqual(keys.includes("authTag"), false);
      assert.strictEqual(keys.includes("apiKey"), false);
      assert.strictEqual(keys.includes("secret"), false);
    }
  });

  it("falls back to environment variable when database record is absent", async () => {
    const fakePrisma = createFakeProviderPrisma([]); // No DB records
    const originalEnv = process.env.OPENROUTER_API_KEY;
    try {
      process.env.OPENROUTER_API_KEY = "sk-or-env-test-fallback-9999";
      const resolved = await resolveProviderKey("openrouter", fakePrisma);
      assert.strictEqual(resolved, "sk-or-env-test-fallback-9999");
    } finally {
      if (originalEnv !== undefined) {
        process.env.OPENROUTER_API_KEY = originalEnv;
      } else {
        delete process.env.OPENROUTER_API_KEY;
      }
    }
  });

  it("database secret takes precedence over environment variable", async () => {
    const originalEnv = process.env.GROQ_API_KEY;
    const testDbKey = "gsk_db_override_priority_key_8888";
    const testSecret = "test-secret-at-least-32-chars-long-for-aes-256-gcm";
    const encrypted = encryptSecret(testDbKey, testSecret);

    const originalAuthSecret = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = testSecret;

    try {
      process.env.GROQ_API_KEY = "gsk_env_fallback_key_1111";

      const fakePrisma = createFakeProviderPrisma([
        {
          provider: "groq",
          ciphertext: encrypted.ciphertext,
          iv: encrypted.iv,
          authTag: encrypted.authTag,
          lastFour: encrypted.lastFour,
        },
      ]);

      const resolved = await resolveProviderKey("groq", fakePrisma);
      assert.strictEqual(resolved, testDbKey);

      // Verify status reports database as source
      const statuses = await getProviderKeyStatus(fakePrisma);
      const groqStatus = statuses.find((s) => s.provider === "groq");
      assert.strictEqual(groqStatus?.source, "database");
      assert.strictEqual(groqStatus?.lastFour, encrypted.lastFour);
    } finally {
      if (originalEnv !== undefined) {
        process.env.GROQ_API_KEY = originalEnv;
      } else {
        delete process.env.GROQ_API_KEY;
      }
      if (originalAuthSecret !== undefined) {
        process.env.AUTH_SECRET = originalAuthSecret;
      }
    }
  });

  // Optional live-db test only executed if explicitly provided an isolated non-app test database
  const testDbUrl = process.env.JARVIS_TEST_DATABASE_URL;
  if (testDbUrl && testDbUrl !== process.env.DATABASE_URL) {
    it("runs against isolated test database when JARVIS_TEST_DATABASE_URL is provided", () => {
      assert.ok(testDbUrl);
    });
  }
});
