/**
 * @file qstash-schedule-service.ts
 * @description Registers and idempotently manages the 15-minute QStash schedule that
 *              replaces Vercel Hobby Cron for JARVIS ScheduleWindow and reminder dispatch.
 *
 * @responsibilities
 * - Build the canonical `/api/cron/jarvis` destination from NEXT_PUBLIC_APP_URL.
 * - Create a every-15-minute cron schedule when QStash token is saved on public HTTPS origins.
 * - Skip registration on localhost and when the token is missing.
 * - Avoid duplicate schedules for the same destination URL.
 *
 * @dependencies
 * - @upstash/qstash: QStash HTTP schedule client
 * - src/server/jarvis/provider-secret-service.ts: Token resolution
 * - src/server/jarvis/telegram-service.ts: Public HTTPS origin guard
 *
 * @usedBy
 * - src/server/actions/settings.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { type OptionalProviderPrismaClient } from "./provider-secret-service";
import { resolveQStashClient } from "./qstash-client";
import { isPublicWebhookBaseUrl } from "./telegram-service";

export const JARVIS_QSTASH_CRON = "*/15 * * * *";

export interface QStashScheduleRegistrationResult {
  attempted: boolean;
  registered: boolean;
  reason?:
    | "localhost"
    | "missing_token"
    | "missing_url"
    | "qstash_error"
    | "network_error";
  destinationUrl?: string;
  scheduleId?: string;
  message: string;
}

/**
 * Builds the QStash destination URL for the JARVIS cron dispatcher.
 */
export function buildJarvisCronDestinationUrl(
  appUrl?: string | null,
): string | null {
  const trimmed = appUrl?.trim();
  if (!trimmed) return null;

  try {
    new URL(trimmed);
    return `${trimmed.replace(/\/+$/, "")}/api/cron/jarvis`;
  } catch {
    return null;
  }
}

function normalizeDestinationForCompare(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

/**
 * Ensures a 15-minute QStash schedule exists for `/api/cron/jarvis` on public HTTPS deployments.
 */
export async function registerJarvisQStashSchedule(options?: {
  appUrl?: string | null;
  qstashToken?: string | null;
  qstashUrl?: string | null;
  client?: OptionalProviderPrismaClient;
}): Promise<QStashScheduleRegistrationResult> {
  const appUrl = options?.appUrl ?? process.env.NEXT_PUBLIC_APP_URL;

  if (!isPublicWebhookBaseUrl(appUrl)) {
    return {
      attempted: false,
      registered: false,
      reason: "localhost",
      message:
        "Upstash credential saved. QStash schedule was not registered because NEXT_PUBLIC_APP_URL is localhost or not a public HTTPS URL.",
    };
  }

  const destinationUrl = buildJarvisCronDestinationUrl(appUrl);
  if (!destinationUrl) {
    return {
      attempted: false,
      registered: false,
      reason: "localhost",
      message:
        "Upstash credential saved. Set NEXT_PUBLIC_APP_URL to your canonical HTTPS site URL before registering the schedule.",
    };
  }

  const resolved = await resolveQStashClient({
    client: options?.client,
    qstashToken: options?.qstashToken,
    qstashUrl: options?.qstashUrl,
  });

  if (!resolved.ok) {
    return {
      attempted: false,
      registered: false,
      reason: resolved.reason,
      destinationUrl,
      message:
        resolved.reason === "missing_url"
          ? "Credentials saved. Add the regional QStash API URL from the console before registering the schedule."
          : "Credentials saved. Add the QStash token to register the 15-minute JARVIS schedule.",
    };
  }

  const qstashClient = resolved.client;
  const destinationKey = normalizeDestinationForCompare(destinationUrl);

  try {
    const existing = await qstashClient.schedules.list();
    const match = existing.find(
      (row) =>
        normalizeDestinationForCompare(row.destination) === destinationKey &&
        row.cron === JARVIS_QSTASH_CRON &&
        !row.isPaused,
    );

    if (match) {
      return {
        attempted: true,
        registered: true,
        destinationUrl,
        scheduleId: match.scheduleId,
        message:
          "Upstash credentials saved. QStash schedule already active for this site (every 15 minutes).",
      };
    }

    const created = await qstashClient.schedules.create({
      destination: destinationUrl,
      cron: JARVIS_QSTASH_CRON,
      method: "POST",
      retries: 3,
    });

    return {
      attempted: true,
      registered: true,
      destinationUrl,
      scheduleId: created.scheduleId,
      message:
        "Upstash credentials saved and QStash schedule registered (every 15 minutes on /api/cron/jarvis).",
    };
  } catch (err: unknown) {
    console.error("[QStashSchedule] Registration failed:", err);
    return {
      attempted: true,
      registered: false,
      reason: "qstash_error",
      destinationUrl,
      message:
        err instanceof Error
          ? `Credentials saved, but QStash schedule registration failed: ${err.message}`
          : "Credentials saved, but QStash schedule registration failed.",
    };
  }
}
