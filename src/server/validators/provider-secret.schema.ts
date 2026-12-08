/**
 * @file provider-secret.schema.ts
 * @description Zod validation schemas for AI provider API keys and Telegram secrets in /admin/settings.
 *
 * @responsibilities
 * - Validate AI provider names against the canonical set (groq, gemini, mistral, openrouter).
 * - Validate non-empty plaintext API keys for encryption and storage.
 * - Validate Telegram bot token, numeric chat id, and webhook secret formats.
 *
 * @dependencies
 * - zod: Schema parsing
 *
 * @usedBy
 * - src/server/actions/settings.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { z } from "zod";
import {
  ASSISTANT_NAME_MAX_LENGTH,
  ASSISTANT_NAME_MIN_LENGTH,
  stripAssistantNameUnsafeChars,
} from "@/lib/assistant-name";
import {
  ALLOWED_PROVIDER_MODELS,
  type RoutedProvider,
} from "@/server/jarvis/router-config";

export const SUPPORTED_PROVIDERS = [
  "groq",
  "gemini",
  "mistral",
  "openrouter",
] as const;

export const aiProviderEnum = z.enum(SUPPORTED_PROVIDERS);

export const saveProviderSecretSchema = z.object({
  provider: aiProviderEnum,
  apiKey: z
    .string()
    .trim()
    .min(1, "API key cannot be empty.")
    .max(500, "API key exceeds maximum length of 500 characters."),
});

export type SaveProviderSecretInput = z.infer<typeof saveProviderSecretSchema>;

export const clearProviderSecretSchema = z.object({
  provider: aiProviderEnum,
});

export type ClearProviderSecretInput = z.infer<
  typeof clearProviderSecretSchema
>;

export const TELEGRAM_SECRET_KINDS = [
  "telegram_bot",
  "telegram_chat",
  "telegram_webhook",
] as const;

export const telegramSecretKindEnum = z.enum(TELEGRAM_SECRET_KINDS);

/**
 * Rewrites common secret pastes into Telegram's secret_token charset
 * (A–Z, a–z, 0–9, underscore, hyphen). Standard base64 from
 * `openssl rand -base64` uses `+`, `/`, and `=` padding, which setWebhook rejects.
 */
export function normalizeTelegramWebhookSecret(raw: string): string {
  let value = raw.trim();
  value = value.replace(/^TELEGRAM_WEBHOOK_SECRET\s*=\s*/i, "");
  value = value.replace(/^["']|["']$/g, "");
  value = value.replace(/\s+/g, "");
  return value.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

export const saveTelegramSecretSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("telegram_bot"),
    value: z
      .string()
      .trim()
      .min(8, "Bot token must be at least 8 characters.")
      .max(256, "Bot token exceeds maximum length of 256 characters.")
      .refine((v) => !/\s/.test(v), "Bot token must not contain whitespace."),
  }),
  z.object({
    kind: z.literal("telegram_chat"),
    value: z
      .string()
      .trim()
      .regex(
        /^-?\d{1,20}$/,
        "Chat ID must be a numeric Telegram ID (e.g., from @userinfobot).",
      ),
  }),
  z.object({
    kind: z.literal("telegram_webhook"),
    value: z
      .string()
      .transform((v) => normalizeTelegramWebhookSecret(v))
      .pipe(
        z
          .string()
          .min(8, "Webhook secret must be at least 8 characters.")
          .max(256, "Webhook secret exceeds maximum length of 256 characters.")
          .regex(
            /^[A-Za-z0-9_-]+$/,
            "Webhook secret may only contain letters, numbers, underscores, and hyphens.",
          ),
      ),
  }),
]);

export type SaveTelegramSecretInput = z.infer<typeof saveTelegramSecretSchema>;

export const clearTelegramSecretSchema = z.object({
  kind: telegramSecretKindEnum,
});

export type ClearTelegramSecretInput = z.infer<
  typeof clearTelegramSecretSchema
>;

export const UPSTASH_SECRET_KINDS = [
  "upstash_redis_url",
  "upstash_redis_token",
  "qstash_url",
  "qstash_token",
  "qstash_current_signing_key",
  "qstash_next_signing_key",
] as const;

export const upstashSecretKindEnum = z.enum(UPSTASH_SECRET_KINDS);

/** Strips env-line prefixes and stray whitespace from pasted Upstash secrets. */
export function normalizeUpstashSecretPaste(
  kind: (typeof UPSTASH_SECRET_KINDS)[number],
  raw: string,
): string {
  const trimmed = raw.trim();
  if (kind === "upstash_redis_url" || kind === "qstash_url") {
    const prefix =
      kind === "upstash_redis_url"
        ? /^UPSTASH_REDIS_REST_URL\s*=\s*/i
        : /^QSTASH_URL\s*=\s*/i;
    const withoutPrefix = trimmed.replace(prefix, "");
    const unquoted = withoutPrefix.replace(/^["']|["']$/g, "");
    const embedded = unquoted.match(/https:\/\/[^\s"']+/);
    return (embedded ? embedded[0] : unquoted).trim();
  }

  let value = trimmed.replace(/^Bearer\s+/i, "");
  const envPrefix =
    kind === "upstash_redis_token"
      ? /^UPSTASH_REDIS_REST_TOKEN\s*=\s*/i
      : kind === "qstash_token"
        ? /^QSTASH_TOKEN\s*=\s*/i
        : kind === "qstash_current_signing_key"
          ? /^QSTASH_CURRENT_SIGNING_KEY\s*=\s*/i
          : /^QSTASH_NEXT_SIGNING_KEY\s*=\s*/i;
  value = value.replace(envPrefix, "");
  value = value.replace(/^["']|["']$/g, "");
  return value.replace(/\s+/g, "");
}

const upstashTokenValue = z
  .string()
  .transform((v) => v)
  .pipe(
    z
      .string()
      .min(
        8,
        "Secret must be at least 8 characters after normalizing the paste.",
      )
      .max(2048, "Secret exceeds maximum length of 2048 characters."),
  );

export const saveUpstashSecretSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("upstash_redis_url"),
    value: z
      .string()
      .transform((v) => normalizeUpstashSecretPaste("upstash_redis_url", v))
      .pipe(
        z
          .string()
          .url("Redis REST URL must be a valid HTTPS URL.")
          .max(512, "Redis REST URL exceeds maximum length of 512 characters.")
          .refine(
            (v) => v.startsWith("https://"),
            "Redis REST URL must use HTTPS.",
          ),
      ),
  }),
  z.object({
    kind: z.literal("upstash_redis_token"),
    value: z
      .string()
      .transform((v) => normalizeUpstashSecretPaste("upstash_redis_token", v))
      .pipe(upstashTokenValue),
  }),
  z.object({
    kind: z.literal("qstash_url"),
    value: z
      .string()
      .transform((v) => normalizeUpstashSecretPaste("qstash_url", v))
      .pipe(
        z
          .string()
          .url("QStash URL must be a valid HTTPS URL.")
          .max(512, "QStash URL exceeds maximum length of 512 characters.")
          .refine((v) => v.startsWith("https://"), "QStash URL must use HTTPS.")
          .refine(
            (v) =>
              /^https:\/\/qstash(?:-[a-z0-9-]+)?\.upstash\.io\/?$/i.test(
                v.replace(/\/+$/, ""),
              ),
            "QStash URL must be an Upstash QStash regional endpoint (e.g. https://qstash-us-east-1.upstash.io).",
          ),
      ),
  }),
  z.object({
    kind: z.literal("qstash_token"),
    value: z
      .string()
      .transform((v) => normalizeUpstashSecretPaste("qstash_token", v))
      .pipe(upstashTokenValue),
  }),
  z.object({
    kind: z.literal("qstash_current_signing_key"),
    value: z
      .string()
      .transform((v) =>
        normalizeUpstashSecretPaste("qstash_current_signing_key", v),
      )
      .pipe(upstashTokenValue),
  }),
  z.object({
    kind: z.literal("qstash_next_signing_key"),
    value: z
      .string()
      .transform((v) =>
        normalizeUpstashSecretPaste("qstash_next_signing_key", v),
      )
      .pipe(upstashTokenValue),
  }),
]);

export type SaveUpstashSecretInput = z.infer<typeof saveUpstashSecretSchema>;

export const clearUpstashSecretSchema = z.object({
  kind: upstashSecretKindEnum,
});

export type ClearUpstashSecretInput = z.infer<typeof clearUpstashSecretSchema>;

export const INTEGRATION_SECRET_KINDS = ["murf", "firecrawl"] as const;

export const integrationSecretKindEnum = z.enum(INTEGRATION_SECRET_KINDS);

export const saveIntegrationSecretSchema = z.object({
  kind: integrationSecretKindEnum,
  apiKey: z
    .string()
    .trim()
    .min(1, "API key cannot be empty.")
    .max(500, "API key exceeds maximum length of 500 characters."),
});

export const clearIntegrationSecretSchema = z.object({
  kind: integrationSecretKindEnum,
});

export const updateJarvisVoiceSettingsSchema = z.object({
  activeVoiceProvider: z.enum(["murf", "edge"]),
  activeVoiceId: z.string().trim().max(128).nullable().optional(),
  voiceCallAutoSend: z.boolean().optional(),
  murfMonthlyCharCap: z.number().int().min(1000).max(10_000_000).optional(),
  reserveMurfForLiveCall: z.boolean().optional(),
  pairedEdgeVoiceId: z.string().trim().min(1).max(128).optional(),
});

export const updateJarvisAssistantNameSchema = z.object({
  assistantName: z
    .string()
    .transform((val) => stripAssistantNameUnsafeChars(val))
    .refine(
      (val) =>
        val.length >= ASSISTANT_NAME_MIN_LENGTH &&
        val.length <= ASSISTANT_NAME_MAX_LENGTH,
      {
        message: `Assistant name must be ${ASSISTANT_NAME_MIN_LENGTH} to ${ASSISTANT_NAME_MAX_LENGTH} characters.`,
      },
    ),
});

export const updateJarvisPreferredAddressSchema = z.object({
  preferredAddress: z
    .string()
    .trim()
    .max(40, "Preferred address must be 40 characters or fewer.")
    .nullable()
    .optional(),
});

export const updateJarvisOrchestrationSettingsSchema = z.object({
  orchestrationMode: z.enum(["auto", "manual"]),
  maxParallelAgents: z.number().int().min(1).max(4).optional(),
  ragTopK: z.number().int().min(1).max(10).optional(),
});

export const adminVoicePreviewSchema = z.object({
  activeVoiceProvider: z.enum(["murf", "edge"]),
  activeVoiceId: z.string().trim().max(128).nullable().optional(),
});

const modelTierPickSchema = z.object({
  fast: z.string().trim().min(1).max(128).optional(),
  reasoning: z.string().trim().min(1).max(128).optional(),
});

export const updateJarvisModelPreferencesSchema = z
  .object({
    groq: modelTierPickSchema.optional(),
    gemini: modelTierPickSchema.optional(),
    mistral: modelTierPickSchema.optional(),
    openrouter: modelTierPickSchema.optional(),
  })
  .superRefine((prefs, ctx) => {
    for (const [provider, tiers] of Object.entries(prefs)) {
      if (!tiers) continue;
      const allowed = ALLOWED_PROVIDER_MODELS[provider as RoutedProvider];
      if (!allowed) continue;
      if (tiers.fast && !allowed.fast.includes(tiers.fast)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Model "${tiers.fast}" is not allowed for ${provider} fast tier.`,
          path: [provider, "fast"],
        });
      }
      if (tiers.reasoning && !allowed.reasoning.includes(tiers.reasoning)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Model "${tiers.reasoning}" is not allowed for ${provider} reasoning tier.`,
          path: [provider, "reasoning"],
        });
      }
    }
  });
