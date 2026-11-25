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
