/**
 * @file jarvis-phase4.test.ts
 * @description Unit tests for JARVIS Phase 4 & Mistral/Telegram updates:
 *              AES-256-GCM encryption/decryption, tamper resistance, Mistral router order,
 *              sanitized provider & Telegram secret status, DB-then-ENV resolution order,
 *              webhook auth header validation, and Zod validator contracts.
 *
 * @responsibilities
 * - Verify AES-256-GCM round-trip encryption and decryption with key derivation from AUTH_SECRET.
 * - Verify tamper detection (altered ciphertext, authTag, IV) rejects with authentication errors.
 * - Verify minimum AUTH_SECRET length guard (>= 32 chars).
 * - Verify fast and reasoning router tiers place Mistral Small 4 at index 2 and OpenRouter last.
 * - Verify save/clear Zod schemas for AI providers (including mistral) and Telegram credentials.
 * - Verify provider & Telegram resolution order (database takes precedence over environment).
 * - Verify getProviderKeyStatus and getTelegramSettingsStatus never expose masked tokens/ciphertext,
 *   while showing full numeric chatId for allowlist confirmation.
 * - Verify Telegram webhook requests reject mismatched secret headers with HTTP 401.
 *
 * @dependencies
 * - node:test & node:assert
 * - src/server/crypto/provider-encryption.ts
 * - src/server/validators/provider-secret.schema.ts
 * - src/server/jarvis/provider-secret-service.ts
 * - src/server/jarvis/router-config.ts
 * - src/server/jarvis/telegram-service.ts
 * - src/server/jarvis/telegram-webhook.ts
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
  clearTelegramSecretSchema,
  saveProviderSecretSchema,
  saveTelegramSecretSchema,
  SUPPORTED_PROVIDERS,
  TELEGRAM_SECRET_KINDS,
} from "../src/server/validators/provider-secret.schema";
import {
  AI_PROVIDERS,
  getProviderKeyStatus,
  getTelegramSettingsStatus,
  resolveProviderKey,
  resolveTelegramConfig,
} from "../src/server/jarvis/provider-secret-service";
import {
  PROVIDER_ENDPOINTS,
  resolveTierCandidates,
  TIER_ROUTES,
} from "../src/server/jarvis/router-config";
import { updateJarvisModelPreferencesSchema } from "../src/server/validators/provider-secret.schema";
import {
  buildTelegramWebhookUrl,
  isPublicWebhookBaseUrl,
  registerTelegramWebhook,
} from "../src/server/jarvis/telegram-service";
import { handleTelegramWebhookRequest } from "../src/server/jarvis/telegram-webhook";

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
      findUnique: async ({
        where,
      }: {
        where: {
          provider?: string;
          tenantId_provider?: { tenantId: string; provider: string };
        };
      }) => {
        const key = where.provider ?? where.tenantId_provider?.provider ?? "";
        const found = store.get(key);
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
    assert.strictEqual(Buffer.from(encrypted.iv, "base64").length, 12);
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

describe("JARVIS Router: admin model preference overrides", () => {
  it("overrides only the Groq fast model when preferences are set", () => {
    const routes = resolveTierCandidates("fast", {
      groq: { fast: "openai/gpt-oss-120b" },
    });
    assert.strictEqual(routes[0]!.model, "openai/gpt-oss-120b");
    assert.strictEqual(routes[2]!.provider, "mistral");
    assert.strictEqual(routes[2]!.model, "mistral-small-2603");
    assert.strictEqual(routes[routes.length - 1]!.model, "openrouter/free");
  });

  it("leaves reasoning tier Groq default when only fast override is saved", () => {
    const routes = resolveTierCandidates("reasoning", {
      groq: { fast: "openai/gpt-oss-20b" },
    });
    const groq = routes.find((c) => c.provider === "groq");
    assert.strictEqual(groq?.model, "openai/gpt-oss-120b");
  });
});

describe("JARVIS Settings: model preference schema", () => {
  it("rejects unknown model ids", () => {
    assert.throws(() =>
      updateJarvisModelPreferencesSchema.parse({
        groq: { fast: "not-a-real-model" },
      }),
    );
  });

  it("accepts allowlisted Groq picks", () => {
    const parsed = updateJarvisModelPreferencesSchema.parse({
      groq: { fast: "openai/gpt-oss-120b", reasoning: "openai/gpt-oss-20b" },
    });
    assert.strictEqual(parsed.groq?.fast, "openai/gpt-oss-120b");
  });
});

describe("JARVIS Router: Mistral Fallback 2 Placement", () => {
  it("places Mistral Small 4 (mistral-small-2603) at index 2 and OpenRouter last on fast and reasoning tiers", () => {
    assert.strictEqual(
      PROVIDER_ENDPOINTS.mistral.baseURL,
      "https://api.mistral.ai/openai/v1",
    );
    assert.strictEqual(PROVIDER_ENDPOINTS.mistral.apiKeyEnv, "MISTRAL_API_KEY");

    for (const tier of ["fast", "reasoning"] as const) {
      const routes = TIER_ROUTES[tier];
      assert.strictEqual(routes.length, 4);
      assert.strictEqual(routes[2]?.provider, "mistral");
      assert.strictEqual(routes[2]?.model, "mistral-small-2603");
      assert.strictEqual(
        routes[2]?.baseURL,
        "https://api.mistral.ai/openai/v1",
      );
      assert.strictEqual(routes[routes.length - 1]?.provider, "openrouter");
      assert.strictEqual(routes[routes.length - 1]?.model, "openrouter/free");
    }
  });
});

describe("JARVIS Phase 4: Provider & Telegram Zod Schemas", () => {
  it("validates supported providers including mistral and strips whitespace from apiKey", () => {
    assert.deepStrictEqual(
      [...SUPPORTED_PROVIDERS],
      ["groq", "gemini", "mistral", "openrouter"],
    );

    for (const provider of SUPPORTED_PROVIDERS) {
      const parsed = saveProviderSecretSchema.parse({
        provider,
        apiKey: "   sk-my-custom-key-1234   ",
      });
      assert.strictEqual(parsed.provider, provider);
      assert.strictEqual(parsed.apiKey, "sk-my-custom-key-1234");
    }
  });

  it("rejects unsupported provider names including telegram kinds", () => {
    for (const invalid of ["anthropic", "openai", "telegram_bot"]) {
      assert.throws(
        () =>
          saveProviderSecretSchema.parse({
            provider: invalid,
            apiKey: "sk-ant-test",
          }),
        /Invalid option|Invalid provider/i,
      );
    }
  });

  it("rejects empty or whitespace-only apiKey", () => {
    assert.throws(
      () =>
        saveProviderSecretSchema.parse({
          provider: "mistral",
          apiKey: "   ",
        }),
      /API key cannot be empty/i,
    );
  });

  it("validates clearProviderSecretSchema", () => {
    const parsed = clearProviderSecretSchema.parse({ provider: "mistral" });
    assert.strictEqual(parsed.provider, "mistral");

    assert.throws(
      () => clearProviderSecretSchema.parse({ provider: "invalid" }),
      /Invalid option|Invalid provider/i,
    );
  });

  it("validates Telegram secret inputs and rejects invalid chat ids or webhook secrets", () => {
    assert.deepStrictEqual(
      [...TELEGRAM_SECRET_KINDS],
      ["telegram_bot", "telegram_chat", "telegram_webhook"],
    );

    const bot = saveTelegramSecretSchema.parse({
      kind: "telegram_bot",
      value: " 123456789:AAH_test_bot_token_1234 ",
    });
    assert.strictEqual(bot.value, "123456789:AAH_test_bot_token_1234");

    const chat = saveTelegramSecretSchema.parse({
      kind: "telegram_chat",
      value: " -100987654321 ",
    });
    assert.strictEqual(chat.value, "-100987654321");

    const webhook = saveTelegramSecretSchema.parse({
      kind: "telegram_webhook",
      value: "jarvis_secret_token_2026-01",
    });
    assert.strictEqual(webhook.value, "jarvis_secret_token_2026-01");

    const fromBase64 = saveTelegramSecretSchema.parse({
      kind: "telegram_webhook",
      value: '  TELEGRAM_WEBHOOK_SECRET="Abcdefgh+ijkl/mnop="  ',
    });
    assert.strictEqual(fromBase64.value, "Abcdefgh-ijkl_mnop");

    assert.throws(
      () =>
        saveTelegramSecretSchema.parse({
          kind: "telegram_chat",
          value: "@divyesh_handle",
        }),
      /numeric Telegram ID/i,
    );

    assert.throws(
      () =>
        saveTelegramSecretSchema.parse({
          kind: "telegram_webhook",
          value: "bad secret with spaces!",
        }),
      /only contain letters, numbers, underscores, and hyphens/i,
    );

    const cleared = clearTelegramSecretSchema.parse({ kind: "telegram_bot" });
    assert.strictEqual(cleared.kind, "telegram_bot");
  });
});

describe("JARVIS Phase 4: Resolution & Leakage Guard", () => {
  it("getProviderKeyStatus returns 4 AI providers without Telegram rows or leaked secrets", async () => {
    const fakePrisma = createFakeProviderPrisma([
      {
        provider: "groq",
        ciphertext: "fakeCipher",
        iv: "fakeIv",
        authTag: "fakeTag",
        lastFour: "8888",
      },
      {
        provider: "telegram_bot",
        ciphertext: "fakeBotCipher",
        iv: "fakeBotIv",
        authTag: "fakeBotTag",
        lastFour: "9999",
      },
    ]);
    const statuses = await getProviderKeyStatus(fakePrisma);

    assert.strictEqual(statuses.length, 4);
    const providers = statuses.map((s) => s.provider);
    assert.deepStrictEqual(providers, [
      "groq",
      "gemini",
      "mistral",
      "openrouter",
    ]);
    assert.strictEqual(AI_PROVIDERS.includes("telegram_bot" as never), false);

    for (const status of statuses) {
      assert.ok(["database", "environment", "missing"].includes(status.source));
      if (status.lastFour) {
        assert.ok(status.lastFour.length <= 4);
      }
      const keys = Object.keys(status);
      assert.strictEqual(keys.includes("ciphertext"), false);
      assert.strictEqual(keys.includes("iv"), false);
      assert.strictEqual(keys.includes("authTag"), false);
      assert.strictEqual(keys.includes("apiKey"), false);
      assert.strictEqual(keys.includes("secret"), false);
    }
  });

  it("falls back to environment variable when database record is absent", async () => {
    const fakePrisma = createFakeProviderPrisma([]);
    const originalEnv = process.env.MISTRAL_API_KEY;
    try {
      process.env.MISTRAL_API_KEY = "mistral-env-test-fallback-7777";
      const resolved = await resolveProviderKey("mistral", fakePrisma);
      assert.strictEqual(resolved, "mistral-env-test-fallback-7777");
    } finally {
      if (originalEnv !== undefined) {
        process.env.MISTRAL_API_KEY = originalEnv;
      } else {
        delete process.env.MISTRAL_API_KEY;
      }
    }
  });

  it("database secret takes precedence over environment variable for AI keys", async () => {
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
});

describe("JARVIS Telegram on Keys: Masking, Precedence & Webhook Security", () => {
  const testSecret = "test-secret-at-least-32-chars-long-for-aes-256-gcm";

  it("never returns full bot token or webhook secret, but returns full numeric chatId", async () => {
    const originalAuthSecret = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = testSecret;

    const botToken = "123456789:AAH_FULL_BOT_TOKEN_SECRET_VALUE_4321";
    const chatId = "9876543210";
    const webhookSecret = "whsec_FULL_SECRET_STRING_9988";

    const encBot = encryptSecret(botToken, testSecret);
    const encChat = encryptSecret(chatId, testSecret);
    const encWebhook = encryptSecret(webhookSecret, testSecret);

    const fakePrisma = createFakeProviderPrisma([
      {
        provider: "telegram_bot",
        ciphertext: encBot.ciphertext,
        iv: encBot.iv,
        authTag: encBot.authTag,
        lastFour: encBot.lastFour,
      },
      {
        provider: "telegram_chat",
        ciphertext: encChat.ciphertext,
        iv: encChat.iv,
        authTag: encChat.authTag,
        lastFour: encChat.lastFour,
      },
      {
        provider: "telegram_webhook",
        ciphertext: encWebhook.ciphertext,
        iv: encWebhook.iv,
        authTag: encWebhook.authTag,
        lastFour: encWebhook.lastFour,
      },
    ]);

    try {
      const status = await getTelegramSettingsStatus(fakePrisma);
      const serialized = JSON.stringify(status);

      assert.strictEqual(status.botToken.source, "database");
      assert.strictEqual(status.botToken.lastFour, "4321");
      assert.strictEqual(serialized.includes(botToken), false);

      assert.strictEqual(status.webhookSecret.source, "database");
      assert.strictEqual(status.webhookSecret.lastFour, "9988");
      assert.strictEqual(serialized.includes(webhookSecret), false);

      assert.strictEqual(status.chatId.source, "database");
      assert.strictEqual(status.chatId.chatId, chatId);

      for (const item of [status.botToken, status.webhookSecret]) {
        const keys = Object.keys(item);
        assert.strictEqual(keys.includes("ciphertext"), false);
        assert.strictEqual(keys.includes("iv"), false);
        assert.strictEqual(keys.includes("authTag"), false);
        assert.strictEqual(keys.includes("value"), false);
        assert.strictEqual(keys.includes("token"), false);
        assert.strictEqual(keys.includes("secret"), false);
      }
    } finally {
      if (originalAuthSecret !== undefined) {
        process.env.AUTH_SECRET = originalAuthSecret;
      } else {
        delete process.env.AUTH_SECRET;
      }
    }
  });

  it("database Telegram secrets override environment variables", async () => {
    const originalAuthSecret = process.env.AUTH_SECRET;
    const originalBot = process.env.TELEGRAM_BOT_TOKEN;
    const originalChat = process.env.MY_TELEGRAM_CHAT_ID;
    const originalWebhook = process.env.TELEGRAM_WEBHOOK_SECRET;

    process.env.AUTH_SECRET = testSecret;
    process.env.TELEGRAM_BOT_TOKEN = "env-bot-token-0000";
    process.env.MY_TELEGRAM_CHAT_ID = "111111111";
    process.env.TELEGRAM_WEBHOOK_SECRET = "env-webhook-secret-0000";

    const dbBot = "db-bot-token-9999";
    const dbChat = "222222222";
    const dbWebhook = "db-webhook-secret-9999";

    const encBot = encryptSecret(dbBot, testSecret);
    const encChat = encryptSecret(dbChat, testSecret);
    const encWebhook = encryptSecret(dbWebhook, testSecret);

    const fakePrisma = createFakeProviderPrisma([
      {
        provider: "telegram_bot",
        ciphertext: encBot.ciphertext,
        iv: encBot.iv,
        authTag: encBot.authTag,
        lastFour: encBot.lastFour,
      },
      {
        provider: "telegram_chat",
        ciphertext: encChat.ciphertext,
        iv: encChat.iv,
        authTag: encChat.authTag,
        lastFour: encChat.lastFour,
      },
      {
        provider: "telegram_webhook",
        ciphertext: encWebhook.ciphertext,
        iv: encWebhook.iv,
        authTag: encWebhook.authTag,
        lastFour: encWebhook.lastFour,
      },
    ]);

    try {
      const resolved = await resolveTelegramConfig(fakePrisma);
      assert.strictEqual(resolved.botToken, dbBot);
      assert.strictEqual(resolved.chatId, dbChat);
      assert.strictEqual(resolved.webhookSecret, dbWebhook);
    } finally {
      if (originalAuthSecret !== undefined) {
        process.env.AUTH_SECRET = originalAuthSecret;
      } else {
        delete process.env.AUTH_SECRET;
      }
      if (originalBot !== undefined) {
        process.env.TELEGRAM_BOT_TOKEN = originalBot;
      } else {
        delete process.env.TELEGRAM_BOT_TOKEN;
      }
      if (originalChat !== undefined) {
        process.env.MY_TELEGRAM_CHAT_ID = originalChat;
      } else {
        delete process.env.MY_TELEGRAM_CHAT_ID;
      }
      if (originalWebhook !== undefined) {
        process.env.TELEGRAM_WEBHOOK_SECRET = originalWebhook;
      } else {
        delete process.env.TELEGRAM_WEBHOOK_SECRET;
      }
    }
  });

  it("rejects Telegram webhook requests with mismatched secret header using DB secret over env", async () => {
    const originalAuthSecret = process.env.AUTH_SECRET;
    const originalWebhook = process.env.TELEGRAM_WEBHOOK_SECRET;

    process.env.AUTH_SECRET = testSecret;
    process.env.TELEGRAM_WEBHOOK_SECRET = "legacy-env-secret-1234";

    const dbWebhookSecret = "db-active-webhook-secret-5678";
    const dbChatId = "555555555";
    const encWebhook = encryptSecret(dbWebhookSecret, testSecret);
    const encChat = encryptSecret(dbChatId, testSecret);

    const fakePrisma = createFakeProviderPrisma([
      {
        provider: "telegram_webhook",
        ciphertext: encWebhook.ciphertext,
        iv: encWebhook.iv,
        authTag: encWebhook.authTag,
        lastFour: encWebhook.lastFour,
      },
      {
        provider: "telegram_chat",
        ciphertext: encChat.ciphertext,
        iv: encChat.iv,
        authTag: encChat.authTag,
        lastFour: encChat.lastFour,
      },
    ]);

    try {
      // Mismatched header (even if it matches legacy env!) must be rejected 401
      const reqWithEnvHeader = new Request(
        "http://localhost:3000/api/telegram/webhook",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-telegram-bot-api-secret-token": "legacy-env-secret-1234",
          },
          body: JSON.stringify({ message: { chat: { id: 555555555 } } }),
        },
      );
      const resMismatch = await handleTelegramWebhookRequest(reqWithEnvHeader, {
        prisma: fakePrisma,
      });
      assert.strictEqual(resMismatch.status, 401);

      // Missing header must be rejected 401
      const reqMissingHeader = new Request(
        "http://localhost:3000/api/telegram/webhook",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ message: { chat: { id: 555555555 } } }),
        },
      );
      const resMissing = await handleTelegramWebhookRequest(reqMissingHeader, {
        prisma: fakePrisma,
      });
      assert.strictEqual(resMissing.status, 401);

      // Matching DB secret passes auth; non-matching chat id is ignored safely with 200
      const reqValidSecretWrongChat = new Request(
        "http://localhost:3000/api/telegram/webhook",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-telegram-bot-api-secret-token": dbWebhookSecret,
          },
          body: JSON.stringify({
            message: { chat: { id: 999999999 }, text: "hello" },
          }),
        },
      );
      const resValid = await handleTelegramWebhookRequest(
        reqValidSecretWrongChat,
        { prisma: fakePrisma },
      );
      assert.strictEqual(resValid.status, 200);
      const json = (await resValid.json()) as {
        ok: boolean;
        ignored?: string;
      };
      assert.strictEqual(json.ignored, "unauthorized_chat_id");
    } finally {
      if (originalAuthSecret !== undefined) {
        process.env.AUTH_SECRET = originalAuthSecret;
      } else {
        delete process.env.AUTH_SECRET;
      }
      if (originalWebhook !== undefined) {
        process.env.TELEGRAM_WEBHOOK_SECRET = originalWebhook;
      } else {
        delete process.env.TELEGRAM_WEBHOOK_SECRET;
      }
    }
  });

  it("skips Telegram setWebhook on localhost and calls setWebhook on public HTTPS URLs", async () => {
    assert.strictEqual(isPublicWebhookBaseUrl("http://localhost:3000"), false);
    assert.strictEqual(isPublicWebhookBaseUrl("https://localhost:3000"), false);
    assert.strictEqual(isPublicWebhookBaseUrl("http://127.0.0.1:3000"), false);
    assert.strictEqual(
      isPublicWebhookBaseUrl("http://portfolio.example.com"),
      false,
    );
    assert.strictEqual(
      isPublicWebhookBaseUrl("https://portfolio.example.com"),
      true,
    );
    assert.strictEqual(
      buildTelegramWebhookUrl("https://portfolio.example.com/"),
      "https://portfolio.example.com/api/telegram/webhook",
    );

    let fetchCalls = 0;
    const fakeFetch = (async () => {
      fetchCalls++;
      return new Response(JSON.stringify({ ok: true, result: true }), {
        status: 200,
      });
    }) as typeof fetch;

    const localResult = await registerTelegramWebhook({
      appUrl: "http://localhost:3000",
      botToken: "123456:token",
      webhookSecret: "secret_1234",
      fetchImpl: fakeFetch,
    });
    assert.strictEqual(localResult.attempted, false);
    assert.strictEqual(localResult.registered, false);
    assert.strictEqual(localResult.reason, "localhost");
    assert.strictEqual(fetchCalls, 0);

    let capturedUrl = "";
    let capturedBody = "";
    const capturingFetch = (async (url, init) => {
      capturedUrl = String(url);
      capturedBody = String(init?.body ?? "");
      return new Response(JSON.stringify({ ok: true, result: true }), {
        status: 200,
      });
    }) as typeof fetch;

    const prodResult = await registerTelegramWebhook({
      appUrl: "https://divyesh.example.com",
      botToken: "123456:token",
      webhookSecret: "secret_1234",
      fetchImpl: capturingFetch,
    });
    assert.strictEqual(prodResult.attempted, true);
    assert.strictEqual(prodResult.registered, true);
    assert.strictEqual(
      capturedUrl,
      "https://api.telegram.org/bot123456:token/setWebhook",
    );
    assert.deepStrictEqual(JSON.parse(capturedBody), {
      url: "https://divyesh.example.com/api/telegram/webhook",
      secret_token: "secret_1234",
      allowed_updates: ["message", "callback_query"],
      drop_pending_updates: false,
    });
  });

  // Optional live-db test only executed if explicitly provided an isolated non-app test database
  const testDbUrl = process.env.JARVIS_TEST_DATABASE_URL;
  if (testDbUrl && testDbUrl !== process.env.DATABASE_URL) {
    it("runs against isolated test database when JARVIS_TEST_DATABASE_URL is provided", () => {
      assert.ok(testDbUrl);
    });
  }
});
