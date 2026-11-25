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
      .trim()
      .min(8, "Webhook secret must be at least 8 characters.")
      .max(256, "Webhook secret exceeds maximum length of 256 characters.")
      .regex(
        /^[A-Za-z0-9_-]+$/,
        "Webhook secret may only contain letters, numbers, underscores, and hyphens.",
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
  "qstash_token",
  "qstash_current_signing_key",
  "qstash_next_signing_key",
] as const;

export const upstashSecretKindEnum = z.enum(UPSTASH_SECRET_KINDS);

export const saveUpstashSecretSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("upstash_redis_url"),
    value: z
      .string()
      .trim()
      .url("Redis REST URL must be a valid HTTPS URL.")
      .max(512, "Redis REST URL exceeds maximum length of 512 characters.")
      .refine(
        (v) => v.startsWith("https://"),
        "Redis REST URL must use HTTPS.",
      ),
  }),
  z.object({
    kind: z.literal("upstash_redis_token"),
    value: z
      .string()
      .trim()
      .min(8, "Redis REST token must be at least 8 characters.")
      .max(512, "Redis REST token exceeds maximum length of 512 characters.")
      .refine((v) => !/\s/.test(v), "Token must not contain whitespace."),
  }),
  z.object({
    kind: z.literal("qstash_token"),
    value: z
      .string()
      .trim()
      .min(8, "QStash token must be at least 8 characters.")
      .max(512, "QStash token exceeds maximum length of 512 characters.")
      .refine((v) => !/\s/.test(v), "Token must not contain whitespace."),
  }),
  z.object({
    kind: z.literal("qstash_current_signing_key"),
    value: z
      .string()
      .trim()
      .min(8, "Signing key must be at least 8 characters.")
      .max(512, "Signing key exceeds maximum length of 512 characters.")
      .refine((v) => !/\s/.test(v), "Signing key must not contain whitespace."),
  }),
  z.object({
    kind: z.literal("qstash_next_signing_key"),
    value: z
      .string()
      .trim()
      .min(8, "Signing key must be at least 8 characters.")
      .max(512, "Signing key exceeds maximum length of 512 characters.")
      .refine((v) => !/\s/.test(v), "Signing key must not contain whitespace."),
  }),
]);

export type SaveUpstashSecretInput = z.infer<typeof saveUpstashSecretSchema>;

export const clearUpstashSecretSchema = z.object({
  kind: upstashSecretKindEnum,
});

export type ClearUpstashSecretInput = z.infer<typeof clearUpstashSecretSchema>;
