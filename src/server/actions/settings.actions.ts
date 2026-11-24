/**
 * @file settings.actions.ts
 * @description Next.js Server Actions for managing encrypted AI provider secrets in /admin/settings.
 *              Protected by requireAdminSession(). Sanitized output never reveals ciphertext or raw keys.
 *
 * @responsibilities
 * - Guard all settings operations with requireAdminSession().
 * - Validate mutation inputs with saveProviderSecretSchema and clearProviderSecretSchema.
 * - Call provider-secret-service to read status, encrypt new keys, and remove database rows.
 * - Revalidate and return refreshed provider status to the client.
 *
 * @dependencies
 * - src/server/auth/session.ts: Admin authentication guard
 * - src/server/validators/provider-secret.schema.ts: Zod schemas
 * - src/server/jarvis/provider-secret-service.ts: Secret management service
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
  getProviderKeyStatus,
  type ProviderKeyStatus,
  saveProviderSecret,
} from "@/server/jarvis/provider-secret-service";
import {
  clearProviderSecretSchema,
  saveProviderSecretSchema,
} from "@/server/validators/provider-secret.schema";

export interface SettingsActionResult {
  success: boolean;
  error?: string;
  providers?: ProviderKeyStatus[];
}

/**
 * Fetches current provider key configuration status (sanitized: source + lastFour only).
 */
export async function getProviderStatusAction(): Promise<SettingsActionResult> {
  try {
    await requireAdminSession();
    const providers = await getProviderKeyStatus();
    return { success: true, providers };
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

    const validated = saveProviderSecretSchema.parse({
      provider,
      apiKey,
    });

    await saveProviderSecret(validated.provider, validated.apiKey);
    const providers = await getProviderKeyStatus();

    return {
      success: true,
      providers,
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
 * Clears an encrypted database key for a provider, falling back to environment variable.
 */
export async function clearProviderSecretAction(
  provider: string,
): Promise<SettingsActionResult> {
  try {
    await requireAdminSession();

    const validated = clearProviderSecretSchema.parse({ provider });

    await clearProviderSecret(validated.provider as AiProvider);
    const providers = await getProviderKeyStatus();

    return {
      success: true,
      providers,
    };
  } catch (err: unknown) {
    return {
      success: false,
      error:
        err instanceof Error ? err.message : "Failed to clear provider secret.",
    };
  }
}
