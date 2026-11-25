/**
 * @file settings.actions.ts
 * @description Next.js Server Actions for managing encrypted AI provider secrets and
 *              Telegram configuration in /admin/settings.
 *              Protected by requireAdminSession(). Never leaks ciphertext, AI keys,
 *              Telegram bot token, or webhook secret.
 *
 * @responsibilities
 * - Guard all settings operations with requireAdminSession().
 * - Validate mutation inputs with Zod schemas in src/server/validators/provider-secret.schema.ts.
 * - Save and clear AI provider secrets (groq, gemini, mistral, openrouter).
 * - Save and clear Telegram credentials (telegram_bot, telegram_chat, telegram_webhook).
 * - Re-register Telegram webhook when bot token or webhook secret changes on public HTTPS origins.
 * - Return sanitized status (source, lastFour, updatedAt, plus chatId allowlist number).
 *
 * @dependencies
 * - src/server/auth/session.ts: Admin authentication guard
 * - src/server/validators/provider-secret.schema.ts: Zod schemas
 * - src/server/jarvis/provider-secret-service.ts: Secret management service
 * - src/server/jarvis/telegram-service.ts: Telegram webhook registration
 *
 * @usedBy
 * - src/app/admin/(dashboard)/settings/page.tsx
 * - src/components/admin/settings/settings-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use server";

import { requireAdminSession } from "@/server/auth/session";
import {
  type AiProvider,
  clearProviderSecret,
  clearTelegramSecret,
  getProviderKeyStatus,
  getTelegramSettingsStatus,
  type ProviderKeyStatus,
  saveProviderSecret,
  saveTelegramSecret,
  type TelegramSecretKind,
  type TelegramSettingsStatus,
} from "@/server/jarvis/provider-secret-service";
import {
  registerTelegramWebhook,
  type WebhookRegistrationResult,
} from "@/server/jarvis/telegram-service";
import {
  clearProviderSecretSchema,
  clearTelegramSecretSchema,
  saveProviderSecretSchema,
  saveTelegramSecretSchema,
} from "@/server/validators/provider-secret.schema";

export interface SettingsActionResult {
  success: boolean;
  error?: string;
  providers?: ProviderKeyStatus[];
  telegram?: TelegramSettingsStatus;
  webhookStatus?: WebhookRegistrationResult;
}

async function loadSanitizedSettings() {
  const [providers, telegram] = await Promise.all([
    getProviderKeyStatus(),
    getTelegramSettingsStatus(),
  ]);
  return { providers, telegram };
}

/**
 * Fetches current AI provider and Telegram configuration status.
 */
export async function getProviderStatusAction(): Promise<SettingsActionResult> {
  try {
    await requireAdminSession();
    const { providers, telegram } = await loadSanitizedSettings();
    return { success: true, providers, telegram };
  } catch (err: unknown) {
    return {
      success: false,
      error:
        err instanceof Error ? err.message : "Failed to load provider status.",
    };
  }
}

/**
 * Encrypts and saves or replaces an AI provider API key in the database.
 */
export async function saveProviderSecretAction(
  provider: string,
  apiKey: string,
): Promise<SettingsActionResult> {
  try {
    await requireAdminSession();

    const parsed = saveProviderSecretSchema.safeParse({
      provider,
      apiKey,
    });

    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? "Invalid AI provider input.",
      };
    }

    await saveProviderSecret(parsed.data.provider, parsed.data.apiKey);
    const { providers, telegram } = await loadSanitizedSettings();

    return {
      success: true,
      providers,
      telegram,
    };
  } catch (err: unknown) {
    return {
      success: false,
      error:
        err instanceof Error
          ? err.message
          : "Failed to save encrypted provider key.",
    };
  }
}

/**
 * Clears an encrypted database key for an AI provider, falling back to environment variable.
 */
export async function clearProviderSecretAction(
  provider: string,
): Promise<SettingsActionResult> {
  try {
    await requireAdminSession();

    const parsed = clearProviderSecretSchema.safeParse({ provider });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? "Invalid AI provider.",
      };
    }

    await clearProviderSecret(parsed.data.provider as AiProvider);
    const { providers, telegram } = await loadSanitizedSettings();

    return {
      success: true,
      providers,
      telegram,
    };
  } catch (err: unknown) {
    return {
      success: false,
      error:
        err instanceof Error ? err.message : "Failed to clear provider secret.",
    };
  }
}

/**
 * Encrypts and saves or replaces a Telegram credential in the database.
 * When saving bot token or webhook secret, attempts Telegram setWebhook registration
 * on public HTTPS deployments (or reports localhost skip notice).
 */
export async function saveTelegramSecretAction(
  kind: string,
  value: string,
): Promise<SettingsActionResult> {
  try {
    await requireAdminSession();

    const parsed = saveTelegramSecretSchema.safeParse({ kind, value });
    if (!parsed.success) {
      return {
        success: false,
        error:
          parsed.error.issues[0]?.message ?? "Invalid Telegram credential.",
      };
    }

    await saveTelegramSecret(parsed.data.kind, parsed.data.value);

    let webhookStatus: WebhookRegistrationResult | undefined;
    if (
      parsed.data.kind === "telegram_bot" ||
      parsed.data.kind === "telegram_webhook"
    ) {
      webhookStatus = await registerTelegramWebhook();
    }

    const { providers, telegram } = await loadSanitizedSettings();

    return {
      success: true,
      providers,
      telegram,
      webhookStatus,
    };
  } catch (err: unknown) {
    return {
      success: false,
      error:
        err instanceof Error
          ? err.message
          : "Failed to save encrypted Telegram credential.",
    };
  }
}

/**
 * Clears an encrypted database Telegram credential, restoring legacy env fallback if present.
 */
export async function clearTelegramSecretAction(
  kind: string,
): Promise<SettingsActionResult> {
  try {
    await requireAdminSession();

    const parsed = clearTelegramSecretSchema.safeParse({ kind });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message ?? "Invalid Telegram key type.",
      };
    }

    await clearTelegramSecret(parsed.data.kind as TelegramSecretKind);
    const { providers, telegram } = await loadSanitizedSettings();

    return {
      success: true,
      providers,
      telegram,
    };
  } catch (err: unknown) {
    return {
      success: false,
      error:
        err instanceof Error
          ? err.message
          : "Failed to clear Telegram credential.",
    };
  }
}
