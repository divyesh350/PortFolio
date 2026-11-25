/**
 * @file usage-log.ts
 * @description Fire-and-forget telemetry writer for all outbound API and infra calls.
 *              Never stores prompts, messages, audio, or secrets.
 */

import { getPrisma } from "@/server/db/prisma";

export const USAGE_SURFACES = [
  "chat",
  "embedding",
  "transcription",
  "tts",
  "search",
  "telegram",
  "qstash",
  "redis",
] as const;
export type UsageSurface = (typeof USAGE_SURFACES)[number];

export const USAGE_OPERATIONS = [
  "completion",
  "embed",
  "transcribe",
  "synthesize",
  "web_search",
  "scrape_url",
  "send_message",
  "send_voice",
  "tick",
  "cooldown_check",
  "cooldown_set",
] as const;
export type UsageOperation = (typeof USAGE_OPERATIONS)[number];

export const USAGE_BACKENDS = ["provider", "redis", "memory"] as const;
export type UsageBackend = (typeof USAGE_BACKENDS)[number];

export interface RecordApiUsageInput {
  surface: UsageSurface;
  operation: UsageOperation;
  backend?: UsageBackend;
  provider: string;
  model: string;
  tier?: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  latencyMs: number;
  statusCode: number;
  errorMessage?: string;
}

/**
 * Persists a usage row without blocking the caller. Swallows DB errors.
 */
export function recordApiUsage(data: RecordApiUsageInput): void {
  void (async () => {
    try {
      const prisma = getPrisma();
      await prisma.llmUsageLog.create({
        data: {
          surface: data.surface,
          operation: data.operation,
          backend: data.backend ?? "provider",
          provider: data.provider,
          model: data.model,
          tier: data.tier ?? "—",
          promptTokens: data.promptTokens ?? 0,
          completionTokens: data.completionTokens ?? 0,
          totalTokens: data.totalTokens ?? 0,
          latencyMs: data.latencyMs,
          statusCode: data.statusCode,
          errorMessage: data.errorMessage,
        },
      });
    } catch (err) {
      console.error("[JARVIS UsageLog] Failed to record usage:", err);
    }
  })();
}
