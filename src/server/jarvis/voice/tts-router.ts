/**
 * @file tts-router.ts
 * @description Usage-aware TTS quota router for Murf Falcon 2.1 vs Microsoft Edge-TTS twins.
 *              Tracks IST monthly Murf character usage in Upstash Redis, raises amber alerts
 *              at 80%, auto-switches to a paired Edge neural voice at 95% or cooldown, and
 *              supports reserving Murf capacity strictly for Live Call sessions.
 *
 * @responsibilities
 * - Re-export pure Edge twin map & quota snapshot helpers from `voice-twins.ts`.
 * - Track monthly Murf character counts in `voice:usage:murf:YYYY-MM` (IST).
 * - Resolve channel-aware TTS dispatch plans (`live` | `telegram` | `briefing`).
 * - Never count admin voice previews toward production quota unless explicitly requested.
 *
 * @dependencies
 * - src/server/jarvis/circuit-breaker.ts: getUpstashRedisClient, isCoolingDown
 * - src/server/jarvis/usage-log.ts: getIstDateKey
 * - src/server/jarvis/voice-settings-repository.ts: JarvisSettingsRecord
 * - src/server/jarvis/voice/voice-twins.ts: twin map and quota math
 *
 * @usedBy
 * - src/server/jarvis/voice-service.ts
 * - src/server/jarvis/usage-repository.ts
 * - src/server/actions/settings.actions.ts
 * - src/app/admin/(dashboard)/preferences/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { getPrisma } from "@/server/db/prisma";
import { getUpstashRedisClient, isCoolingDown } from "../circuit-breaker";
import { getIstDateKey } from "../usage-log";
import type { JarvisSettingsRecord } from "../voice-settings-repository";
import {
  computeMurfQuotaSnapshot,
  CURATED_EDGE_TWIN_VOICES,
  DEFAULT_EDGE_FALLBACK_VOICE_ID,
  type EdgeTwinVoiceOption,
  MURF_AMBER_THRESHOLD,
  MURF_EDGE_TWIN_MAP,
  MURF_HARD_SWITCH_THRESHOLD,
  type MurfWarningLevel,
  resolveEdgeTwinVoiceId,
  validateVoiceTwinPairing,
  VOICE_TWIN_CATALOG,
  type VoiceTwinDefinition,
} from "./voice-twins";

export {
  computeMurfQuotaSnapshot,
  CURATED_EDGE_TWIN_VOICES,
  DEFAULT_EDGE_FALLBACK_VOICE_ID,
  MURF_AMBER_THRESHOLD,
  MURF_EDGE_TWIN_MAP,
  MURF_HARD_SWITCH_THRESHOLD,
  resolveEdgeTwinVoiceId,
  validateVoiceTwinPairing,
  VOICE_TWIN_CATALOG,
};
export type { EdgeTwinVoiceOption, MurfWarningLevel, VoiceTwinDefinition };

export type TtsChannel = "live" | "telegram" | "briefing";

const MURF_MONTHLY_TTL_SECONDS = 65 * 24 * 60 * 60;

/**
 * Returns the IST month Redis key `voice:usage:murf:YYYY-MM`.
 */
export function getMurfMonthlyUsageRedisKey(date: Date = new Date()): string {
  const istMonth = getIstDateKey(date).slice(0, 7);
  return `voice:usage:murf:${istMonth}`;
}

/**
 * Reads Murf monthly character usage from Upstash Redis (fail-open to 0).
 */
export async function getMurfMonthlyUsageChars(options?: {
  getRedisFn?: typeof getUpstashRedisClient;
  now?: Date;
}): Promise<number> {
  try {
    const redis = await (options?.getRedisFn ?? getUpstashRedisClient)();
    if (!redis) return 0;
    const raw = await redis.get<number | string>(
      getMurfMonthlyUsageRedisKey(options?.now),
    );
    const parsed = typeof raw === "number" ? raw : Number(raw ?? 0);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
  } catch {
    return 0;
  }
}

/**
 * Increments monthly Murf character usage in Redis after real non-preview synthesis.
 */
export async function incrementMurfMonthlyUsageInAfter(
  charCount: number,
  options?: {
    getRedisFn?: typeof getUpstashRedisClient;
    now?: Date;
  },
): Promise<number | null> {
  const amount = Math.max(0, Math.round(charCount));
  if (amount === 0) return null;

  try {
    const redis = await (options?.getRedisFn ?? getUpstashRedisClient)();
    if (!redis) return null;
    const key = getMurfMonthlyUsageRedisKey(options?.now);
    const updated = await redis.incrby(key, amount);
    await redis.expire(key, MURF_MONTHLY_TTL_SECONDS).catch(() => {});
    return updated;
  } catch {
    return null;
  }
}

export interface TtsDispatchPlan {
  provider: "murf" | "edge";
  murfVoiceId: string;
  edgeVoiceId: string;
  reason:
    | "murf_active"
    | "edge_selected"
    | "reserved_for_live"
    | "murf_cooling_down"
    | "murf_quota_cutoff"
    | "murf_key_missing";
  quota: ReturnType<typeof computeMurfQuotaSnapshot>;
}

export async function loadVoiceTwinsFromDb(prismaOverride?: {
  voiceTwin?: {
    findMany(): Promise<
      Array<{
        murfVoiceId: string;
        edgeVoiceId: string;
        gender: string;
        locale: string;
      }>
    >;
  };
}): Promise<VoiceTwinDefinition[]> {
  try {
    const prisma =
      prismaOverride ??
      (process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT)
        ? null
        : (getPrisma() as unknown as {
            voiceTwin?: {
              findMany(): Promise<
                Array<{
                  murfVoiceId: string;
                  edgeVoiceId: string;
                  gender: string;
                  locale: string;
                }>
              >;
            };
          }));
    if (!prisma?.voiceTwin) return VOICE_TWIN_CATALOG;
    const rows = await prisma.voiceTwin.findMany();
    if (!rows || rows.length === 0) return VOICE_TWIN_CATALOG;
    return rows.map((r) => ({
      murfVoiceId: r.murfVoiceId,
      edgeVoiceId: r.edgeVoiceId,
      gender: r.gender === "female" ? "female" : "male",
      locale: r.locale || "en-US",
    }));
  } catch {
    return VOICE_TWIN_CATALOG;
  }
}

export async function syncVoiceTwinsTable(
  prismaOverride?: ReturnType<typeof getPrisma>,
): Promise<number> {
  const prisma = prismaOverride ?? getPrisma();
  let count = 0;
  for (const row of VOICE_TWIN_CATALOG) {
    await prisma.voiceTwin.upsert({
      where: { murfVoiceId: row.murfVoiceId },
      update: {
        edgeVoiceId: row.edgeVoiceId,
        gender: row.gender,
        locale: row.locale,
      },
      create: {
        murfVoiceId: row.murfVoiceId,
        edgeVoiceId: row.edgeVoiceId,
        gender: row.gender,
        locale: row.locale,
      },
    });
    count++;
  }
  return count;
}

/**
 * Determines whether a TTS turn should use Murf Falcon 2.1 or switch directly to its Edge twin.
 */
export async function resolveTtsDispatchPlan(options: {
  settings: JarvisSettingsRecord;
  channel: TtsChannel;
  hasMurfKey: boolean;
  voiceTwins?: readonly VoiceTwinDefinition[];
  /** Pre-fetched monthly Murf character count from single Redis MGET. */
  usedChars?: number | null;
  /** Pre-fetched `cooldown:murf:tts` state from single Redis MGET. */
  isMurfCoolingDown?: boolean | null;
  isCoolingDownFn?: typeof isCoolingDown;
  getRedisFn?: typeof getUpstashRedisClient;
  getMonthlyUsageFn?: (opts?: {
    getRedisFn?: typeof getUpstashRedisClient;
  }) => Promise<number>;
}): Promise<TtsDispatchPlan> {
  const { settings, channel, hasMurfKey } = options;
  const murfVoiceId = settings.activeVoiceId?.trim() || "Gordon";
  const dbTwins = options.voiceTwins ?? (await loadVoiceTwinsFromDb());
  const edgeVoiceId = resolveEdgeTwinVoiceId(
    murfVoiceId,
    settings.pairedEdgeVoiceId,
    dbTwins,
  );

  const usedChars =
    typeof options.usedChars === "number" && Number.isFinite(options.usedChars)
      ? Math.max(0, Math.round(options.usedChars))
      : await (options.getMonthlyUsageFn ?? getMurfMonthlyUsageChars)({
          getRedisFn: options.getRedisFn,
        });
  const quota = computeMurfQuotaSnapshot(
    usedChars,
    settings.murfMonthlyCharCap,
  );

  if (settings.activeVoiceProvider !== "murf") {
    const explicitEdgeVoice = settings.activeVoiceId?.trim();
    return {
      provider: "edge",
      murfVoiceId,
      edgeVoiceId:
        explicitEdgeVoice && !MURF_EDGE_TWIN_MAP[explicitEdgeVoice]
          ? explicitEdgeVoice
          : edgeVoiceId,
      reason: "edge_selected",
      quota,
    };
  }

  if (channel !== "live" && settings.reserveMurfForLiveCall) {
    return {
      provider: "edge",
      murfVoiceId,
      edgeVoiceId,
      reason: "reserved_for_live",
      quota,
    };
  }

  if (quota.ratio >= MURF_HARD_SWITCH_THRESHOLD) {
    return {
      provider: "edge",
      murfVoiceId,
      edgeVoiceId,
      reason: "murf_quota_cutoff",
      quota,
    };
  }

  const cooling =
    typeof options.isMurfCoolingDown === "boolean" && !options.isCoolingDownFn
      ? options.isMurfCoolingDown
      : await (options.isCoolingDownFn ?? isCoolingDown)("murf", "tts").catch(
          () => false,
        );
  if (cooling) {
    return {
      provider: "edge",
      murfVoiceId,
      edgeVoiceId,
      reason: "murf_cooling_down",
      quota,
    };
  }

  if (!hasMurfKey) {
    return {
      provider: "edge",
      murfVoiceId,
      edgeVoiceId,
      reason: "murf_key_missing",
      quota,
    };
  }

  return {
    provider: "murf",
    murfVoiceId,
    edgeVoiceId,
    reason: "murf_active",
    quota,
  };
}
