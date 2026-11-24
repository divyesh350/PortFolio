/**
 * @file provider-secret.schema.ts
 * @description Zod validation schemas for AI provider API key mutations in /admin/settings.
 *
 * @responsibilities
 * - Validate provider names against the canonical set (groq, gemini, openrouter).
 * - Validate non-empty plaintext API keys for encryption and storage.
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

export const SUPPORTED_PROVIDERS = ["groq", "gemini", "openrouter"] as const;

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
