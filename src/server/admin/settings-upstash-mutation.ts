/**
 * @file settings-upstash-mutation.ts
 * @description Shared Upstash credential save/clear logic for API routes (avoids flaky
 *              Server Action IDs across Vercel deploys).
 *
 * @responsibilities
 * - Validate input, encrypt, and persist Upstash secrets.
 * - Register QStash schedule when saving the token on public HTTPS origins.
 * - Return sanitized settings status after mutations.
 *
 * @dependencies
 * - src/server/jarvis/provider-secret-service.ts
 * - src/server/jarvis/qstash-schedule-service.ts
 * - src/server/validators/provider-secret.schema.ts
 *
 * @usedBy
 * - src/app/api/admin/settings/upstash/route.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { revalidatePath } from "next/cache";
import {
  clearUpstashSecret,
  getProviderKeyStatus,
  getTelegramSettingsStatus,
  getUpstashSettingsStatus,
  saveUpstashSecret,
  type UpstashSecretKind,
  type UpstashSettingsStatus,
} from "@/server/jarvis/provider-secret-service";
import {
  registerJarvisQStashSchedule,
  type QStashScheduleRegistrationResult,
} from "@/server/jarvis/qstash-schedule-service";
import {
  clearUpstashSecretSchema,
  saveUpstashSecretSchema,
} from "@/server/validators/provider-secret.schema";

export interface UpstashSettingsMutationResult {
  success: boolean;
  error?: string;
  upstash?: UpstashSettingsStatus;
  qstashScheduleStatus?: QStashScheduleRegistrationResult;
}

export async function saveUpstashSetting(
  kind: string,
  value: string,
): Promise<UpstashSettingsMutationResult> {
  const parsed = saveUpstashSecretSchema.safeParse({ kind, value });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid Upstash credential.",
    };
  }

  await saveUpstashSecret(parsed.data.kind, parsed.data.value);

  let qstashScheduleStatus: QStashScheduleRegistrationResult | undefined;
  if (
    parsed.data.kind === "qstash_token" ||
    parsed.data.kind === "qstash_url"
  ) {
    qstashScheduleStatus = await registerJarvisQStashSchedule(
      parsed.data.kind === "qstash_token"
        ? { qstashToken: parsed.data.value }
        : { qstashUrl: parsed.data.value },
    );
  }

  revalidatePath("/admin/settings");
  const upstash = await getUpstashSettingsStatus();

  return {
    success: true,
    upstash,
    qstashScheduleStatus,
  };
}

export async function clearUpstashSetting(
  kind: string,
): Promise<UpstashSettingsMutationResult> {
  const parsed = clearUpstashSecretSchema.safeParse({ kind });
  if (!parsed.success) {
    return {
      success: false,
      error:
        parsed.error.issues[0]?.message ?? "Invalid Upstash credential type.",
    };
  }

  await clearUpstashSecret(parsed.data.kind as UpstashSecretKind);
  revalidatePath("/admin/settings");
  const upstash = await getUpstashSettingsStatus();

  return { success: true, upstash };
}

export async function loadSettingsOverview() {
  const [providers, telegram, upstash] = await Promise.all([
    getProviderKeyStatus(),
    getTelegramSettingsStatus(),
    getUpstashSettingsStatus(),
  ]);
  return { providers, telegram, upstash };
}
