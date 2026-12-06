/**
 * @file quota-rotator.ts
 * @description Proactive token-usage & quota-aware AI model rotation engine for JARVIS v10.
 *              Tracks real-time TPM, RPM, RPD, and TPD usage in Upstash Redis (with local
 *              isolate fallback mirror) and rotates past models hitting >= 85% headroom
 *              BEFORE sending a request that would trigger HTTP 429.
 *
 * @responsibilities
 * - Define per-model rate and token ceilings (`MODEL_QUOTA_LIMITS`).
 * - Build deterministic Redis quota keys (`jarvis:quota:{tpm,rpm,rpd,tpd}:<provider>:<model>:<bucket>`).
 * - Estimate upcoming request input tokens (`estimateRequestTokens`).
 * - Evaluate candidate quota headroom at `QUOTA_ROTATION_THRESHOLD` (0.85).
 * - Record token and request increments non-blockingly via `scheduleBackgroundTask`.
 * - Expose live per-model quota snapshots for `/admin/usage`.
 *
 * @dependencies
 * - @langchain/core/language_models/base: BaseLanguageModelInput
 * - @langchain/core/language_models/chat_models: BindToolsInput
 * - @langchain/core/messages: BaseMessage
 * - src/server/jarvis/circuit-breaker.ts: getUpstashRedisClient
 * - src/server/jarvis/usage-log.ts: getIstDateKey, scheduleBackgroundTask
 * - src/server/jarvis/router/tool-schema-normalizer.ts: extractToolMetadata
 *
 * @usedBy
 * - src/server/jarvis/router/model-factory.ts
 * - src/server/jarvis/hot-cache.ts
 * - src/server/jarvis/usage-repository.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import type { BaseLanguageModelInput } from "@langchain/core/language_models/base";
import type { BindToolsInput } from "@langchain/core/language_models/chat_models";
import type { BaseMessage } from "@langchain/core/messages";
import { getUpstashRedisClient } from "../circuit-breaker";
import type { LlmProviderName } from "../types";
import { getIstDateKey, scheduleBackgroundTask } from "../usage-log";
import { extractToolMetadata } from "./tool-schema-normalizer";

export const QUOTA_ROTATION_THRESHOLD = 0.85;

export type RotationReason =
  | "primary"
  | "load_balance"
  | "token_save"
  | "tpm_headroom"
  | "rpd_cap"
  | "tpd_cap"
  | "rpm_cap"
  | "rate_limit_cooldown"
  | "schema_breaker"
  | "empty_output"
  | "fallback_after_error";

export interface ModelQuotaLimits {
  tpmLimit: number | null;
  rpmLimit: number | null;
  rpdLimit: number | null;
  tpdLimit: number | null;
}

export const MODEL_QUOTA_LIMITS: Record<string, ModelQuotaLimits> = {
  "groq:openai/gpt-oss-120b": {
    tpmLimit: 8000,
    rpmLimit: 30,
    rpdLimit: 1000,
    tpdLimit: 200000,
  },
  "groq:openai/gpt-oss-20b": {
    tpmLimit: 8000,
    rpmLimit: 30,
    rpdLimit: 1000,
    tpdLimit: 200000,
  },
  "groq:qwen/qwen3.8-27b": {
    tpmLimit: 6000,
    rpmLimit: 30,
    rpdLimit: 1000,
    tpdLimit: 200000,
  },
  "groq:llama-3.1-8b-instant": {
    tpmLimit: 6000,
    rpmLimit: 30,
    rpdLimit: 14400,
    tpdLimit: 500000,
  },
  "gemini:gemini-4-hydrogen": {
    tpmLimit: 250000,
    rpmLimit: 15,
    rpdLimit: null,
    tpdLimit: null,
  },
  "gemini:gemini-2.5-flash": {
    tpmLimit: 250000,
    rpmLimit: 15,
    rpdLimit: 250,
    tpdLimit: null,
  },
  "gemini:gemini-2.5-flash-lite": {
    tpmLimit: 250000,
    rpmLimit: 30,
    rpdLimit: 1000,
    tpdLimit: null,
  },
  "mistral:mistral-small-2603": {
    tpmLimit: 100000,
    rpmLimit: 30,
    rpdLimit: null,
    tpdLimit: null,
  },
  "openrouter:*": {
    tpmLimit: null,
    rpmLimit: 20,
    rpdLimit: 50,
    tpdLimit: null,
  },
};

export const TRACKED_QUOTA_MODELS: Array<{
  provider: LlmProviderName;
  model: string;
  label: string;
  writeSafe: boolean;
}> = [
  {
    provider: "gemini",
    model: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    writeSafe: true,
  },
  {
    provider: "gemini",
    model: "gemini-2.5-flash",
    label: "Gemini 2.5 Flash",
    writeSafe: false,
  },
  {
    provider: "gemini",
    model: "gemini-2.5-flash-lite",
    label: "Gemini 2.5 Flash Lite",
    writeSafe: false,
  },
  {
    provider: "groq",
    model: "openai/gpt-oss-120b",
    label: "Groq GPT-OSS 120B",
    writeSafe: true,
  },
  {
    provider: "groq",
    model: "openai/gpt-oss-20b",
    label: "Groq GPT-OSS 20B",
    writeSafe: false,
  },
  {
    provider: "groq",
    model: "qwen/qwen3.8-27b",
    label: "Groq Qwen 3.8 27B",
    writeSafe: false,
  },
  {
    provider: "groq",
    model: "llama-3.1-8b-instant",
    label: "Groq Llama 3.1 8B",
    writeSafe: false,
  },
  {
    provider: "mistral",
    model: "mistral-small-2603",
    label: "Mistral Small 4",
    writeSafe: true,
  },
  {
    provider: "openrouter",
    model: "google/gemma-4-31b-it:free",
    label: "OpenRouter Gemma 4 Free",
    writeSafe: false,
  },
  {
    provider: "openrouter",
    model: "openrouter/free",
    label: "OpenRouter Auto Free",
    writeSafe: false,
  },
];

interface LocalQuotaCounter {
  value: number;
  expiresAt: number;
}

const localQuotaCounters = new Map<string, LocalQuotaCounter>();

export function getEpochMinuteBucket(now: Date = new Date()): number {
  return Math.floor(now.getTime() / 60_000);
}

export function getTpmQuotaKey(
  provider: string,
  model: string,
  now: Date = new Date(),
): string {
  return `jarvis:quota:tpm:${provider}:${model}:${getEpochMinuteBucket(now)}`;
}

export function getRpmQuotaKey(
  provider: string,
  model: string,
  now: Date = new Date(),
): string {
  return `jarvis:quota:rpm:${provider}:${model}:${getEpochMinuteBucket(now)}`;
}

export function getRpdQuotaKey(
  provider: string,
  model: string,
  now: Date = new Date(),
): string {
  return `jarvis:quota:rpd:${provider}:${model}:${getIstDateKey(now)}`;
}

export function getTpdQuotaKey(
  provider: string,
  model: string,
  now: Date = new Date(),
): string {
  return `jarvis:quota:tpd:${provider}:${model}:${getIstDateKey(now)}`;
}

export function getModelQuotaLimits(
  provider: string,
  model: string,
): ModelQuotaLimits {
  const exact = MODEL_QUOTA_LIMITS[`${provider}:${model}`];
  if (exact) return exact;
  const wildcard = MODEL_QUOTA_LIMITS[`${provider}:*`];
  if (wildcard) return wildcard;
  return { tpmLimit: null, rpmLimit: null, rpdLimit: null, tpdLimit: null };
}

/**
 * Returns every quota counter Redis key for tracked models so `hot-cache.ts` can
 * hydrate all counters inside a single startup `MGET`.
 */
export function getAllTrackedQuotaCounterKeys(
  now: Date = new Date(),
): string[] {
  const keys = new Set<string>();
  for (const item of TRACKED_QUOTA_MODELS) {
    keys.add(getTpmQuotaKey(item.provider, item.model, now));
    keys.add(getRpmQuotaKey(item.provider, item.model, now));
    keys.add(getRpdQuotaKey(item.provider, item.model, now));
    keys.add(getTpdQuotaKey(item.provider, item.model, now));
  }
  return Array.from(keys);
}

function getLocalQuotaCounter(key: string): number {
  const entry = localQuotaCounters.get(key);
  if (!entry) return 0;
  if (Date.now() >= entry.expiresAt) {
    localQuotaCounters.delete(key);
    return 0;
  }
  return entry.value;
}

function incrLocalQuotaCounter(
  key: string,
  delta: number,
  ttlSeconds: number,
): void {
  const current = getLocalQuotaCounter(key);
  localQuotaCounters.set(key, {
    value: Math.max(0, current + Math.max(0, Math.round(delta))),
    expiresAt: Date.now() + ttlSeconds * 1000,
  });
}

function readQuotaValue(
  key: string,
  quotaMap?: Record<string, number> | null,
): number {
  const fromMap = quotaMap?.[key];
  const mapVal =
    typeof fromMap === "number" && Number.isFinite(fromMap) ? fromMap : 0;
  return Math.max(mapVal, getLocalQuotaCounter(key));
}

/**
 * Estimates prompt + bound tool schema tokens conservatively before invoking an LLM.
 */
export function estimateRequestTokens(
  input?: BaseLanguageModelInput | string,
  tools?: BindToolsInput[],
): number {
  let chars = 0;

  if (typeof input === "string") {
    chars += input.length;
  } else if (Array.isArray(input)) {
    for (const msg of input) {
      if (typeof msg === "string") {
        chars += msg.length;
      } else if (msg && typeof msg === "object") {
        const content = (msg as BaseMessage).content;
        if (typeof content === "string") {
          chars += content.length;
        } else if (content !== undefined) {
          try {
            chars += JSON.stringify(content).length;
          } catch {
            chars += 200;
          }
        }
      }
    }
  } else if (input && typeof input === "object") {
    try {
      chars += JSON.stringify(input).length;
    } catch {
      chars += 200;
    }
  }

  if (tools && tools.length > 0) {
    for (const tool of tools) {
      const meta = extractToolMetadata(tool);
      if (meta) {
        chars += meta.name.length + meta.description.length;
        try {
          chars += JSON.stringify(meta.rawSchema).length;
        } catch {
          chars += 250;
        }
      } else {
        chars += 300;
      }
    }
  }

  return Math.max(1, Math.ceil(chars / 4));
}

export interface QuotaEvaluation {
  allowed: boolean;
  blockReason: "tpm_headroom" | "rpm_cap" | "rpd_cap" | "tpd_cap" | null;
  used: {
    tpm: number;
    rpm: number;
    rpd: number;
    tpd: number;
  };
  limits: ModelQuotaLimits;
  utilization: {
    tpmPct: number | null;
    rpmPct: number | null;
    rpdPct: number | null;
    tpdPct: number | null;
  };
}

/**
 * Reads the current live usage tuple (`tpm`, `rpm`, `rpd`, `tpd`) for a candidate.
 */
export function readCandidateUsage(
  provider: string,
  model: string,
  quotaMap?: Record<string, number> | null,
  now: Date = new Date(),
): { tpm: number; rpm: number; rpd: number; tpd: number } {
  return {
    tpm: readQuotaValue(getTpmQuotaKey(provider, model, now), quotaMap),
    rpm: readQuotaValue(getRpmQuotaKey(provider, model, now), quotaMap),
    rpd: readQuotaValue(getRpdQuotaKey(provider, model, now), quotaMap),
    tpd: readQuotaValue(getTpdQuotaKey(provider, model, now), quotaMap),
  };
}

const LIGHTWEIGHT_TOKEN_SAVING_MODELS = new Set([
  "mistral-small-2603",
  "openai/gpt-oss-20b",
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
  "qwen/qwen3.8-27b",
  "llama-3.1-8b-instant",
]);

const HEAVY_REASONING_MODELS = new Set([
  "gemini-4-hydrogen",
  "openai/gpt-oss-120b",
]);

/**
 * Ranks healthy candidates to rotate across providers/models and conserve tokens:
 * - Prefers lightweight models before heavy thinking models on read-only turns (`preferLightweight`).
 * - Distributes load across providers/models when a candidate already has `rpm > 0` or higher `rpd`,
 *   while preserving original candidate order when all candidates are unused (`rpm === 0 && rpd === 0`).
 * - Keeps OpenRouter `:free` after tool-reliable providers when tools are bound (`hasTools`).
 */
export function rankBalancedCandidates<
  T extends { provider: string; model: string },
>(
  items: readonly T[],
  options?: {
    quotaMap?: Record<string, number> | null;
    preferLightweight?: boolean;
    hasTools?: boolean;
    now?: Date;
  },
): Array<{ item: T; balanced: boolean; tokenSaved: boolean }> {
  if (items.length <= 1) {
    return items.map((item) => ({
      item,
      balanced: false,
      tokenSaved: false,
    }));
  }

  const now = options?.now ?? new Date();
  const preferLightweight = Boolean(options?.preferLightweight);
  const hasTools = Boolean(options?.hasTools);

  const enriched = items.map((item, idx) => {
    const usage = readCandidateUsage(
      item.provider,
      item.model,
      options?.quotaMap,
      now,
    );
    const limits = getModelQuotaLimits(item.provider, item.model);
    const tpmRatio =
      limits.tpmLimit && limits.tpmLimit > 0 ? usage.tpm / limits.tpmLimit : 0;
    const isOpenRouter = item.provider === "openrouter";

    // Tier cost: 0 = lightweight token-saver, 1 = standard/heavy, 2 = openrouter on tool turns
    let tierCost = 0;
    if (hasTools && isOpenRouter) {
      tierCost = 2;
    } else if (preferLightweight) {
      if (LIGHTWEIGHT_TOKEN_SAVING_MODELS.has(item.model)) {
        tierCost = 0;
      } else if (HEAVY_REASONING_MODELS.has(item.model)) {
        tierCost = 1;
      } else {
        tierCost = isOpenRouter ? 1 : 0;
      }
    }

    return {
      item,
      idx,
      usage,
      tpmRatio,
      tierCost,
    };
  });

  const minRpd = Math.min(...enriched.map((e) => e.usage.rpd));
  const minRpm = Math.min(...enriched.map((e) => e.usage.rpm));

  const sorted = [...enriched].sort((a, b) => {
    if (a.tierCost !== b.tierCost) return a.tierCost - b.tierCost;

    // Rotate away from candidates already called in the current minute
    const aBusyMin = a.usage.rpm > minRpm ? 1 : 0;
    const bBusyMin = b.usage.rpm > minRpm ? 1 : 0;
    if (aBusyMin !== bBusyMin) return aBusyMin - bBusyMin;

    // Balance daily request counts across providers once traffic starts accumulating
    const aRpdBucket = a.usage.rpd > minRpd ? a.usage.rpd - minRpd : 0;
    const bRpdBucket = b.usage.rpd > minRpd ? b.usage.rpd - minRpd : 0;
    if (aRpdBucket !== bRpdBucket) return aRpdBucket - bRpdBucket;

    // Break ties by lower current-minute TPM utilization ratio when active
    if (Math.abs(a.tpmRatio - b.tpmRatio) >= 0.05) {
      return a.tpmRatio - b.tpmRatio;
    }

    return a.idx - b.idx;
  });

  const first = sorted[0]!;
  return sorted.map((entry, pos) => ({
    item: entry.item,
    balanced: pos === 0 && entry.idx !== 0 && !preferLightweight,
    tokenSaved:
      pos === 0 && entry.idx !== 0 && preferLightweight && first.tierCost === 0,
  }));
}

/**
 * Checks whether a candidate model has sufficient TPM/RPM/RPD/TPD headroom below the 85% cap.
 */
export function evaluateCandidateQuota(
  provider: string,
  model: string,
  estimatedTokens: number,
  quotaMap?: Record<string, number> | null,
  now: Date = new Date(),
  threshold: number = QUOTA_ROTATION_THRESHOLD,
): QuotaEvaluation {
  const limits = getModelQuotaLimits(provider, model);
  const tpm = readQuotaValue(getTpmQuotaKey(provider, model, now), quotaMap);
  const rpm = readQuotaValue(getRpmQuotaKey(provider, model, now), quotaMap);
  const rpd = readQuotaValue(getRpdQuotaKey(provider, model, now), quotaMap);
  const tpd = readQuotaValue(getTpdQuotaKey(provider, model, now), quotaMap);

  const safeEst = Math.max(0, Math.round(estimatedTokens));
  const pct = (used: number, limit: number | null): number | null =>
    limit && limit > 0
      ? Math.min(100, Math.round((used / limit) * 1000) / 10)
      : null;

  const utilization = {
    tpmPct: pct(tpm, limits.tpmLimit),
    rpmPct: pct(rpm, limits.rpmLimit),
    rpdPct: pct(rpd, limits.rpdLimit),
    tpdPct: pct(tpd, limits.tpdLimit),
  };

  let blockReason: QuotaEvaluation["blockReason"] = null;

  if (limits.tpmLimit !== null && tpm + safeEst > limits.tpmLimit * threshold) {
    blockReason = "tpm_headroom";
  } else if (limits.rpmLimit !== null && rpm + 1 > limits.rpmLimit) {
    blockReason = "rpm_cap";
  } else if (limits.rpdLimit !== null && rpd >= limits.rpdLimit * threshold) {
    blockReason = "rpd_cap";
  } else if (
    limits.tpdLimit !== null &&
    tpd + safeEst > limits.tpdLimit * threshold
  ) {
    blockReason = "tpd_cap";
  }

  return {
    allowed: blockReason === null,
    blockReason,
    used: { tpm, rpm, rpd, tpd },
    limits,
    utilization,
  };
}

/**
 * Increments TPM, RPM, RPD, and TPD counters in local isolate cache immediately
 * and persists to Upstash Redis in the background (`after()`).
 */
export function recordModelQuotaUsage(
  provider: string,
  model: string,
  totalTokens: number,
  now: Date = new Date(),
): void {
  const safeTokens = Math.max(0, Math.round(totalTokens));
  const tpmKey = getTpmQuotaKey(provider, model, now);
  const rpmKey = getRpmQuotaKey(provider, model, now);
  const rpdKey = getRpdQuotaKey(provider, model, now);
  const tpdKey = getTpdQuotaKey(provider, model, now);

  incrLocalQuotaCounter(tpmKey, safeTokens, 120);
  incrLocalQuotaCounter(rpmKey, 1, 120);
  incrLocalQuotaCounter(rpdKey, 1, 172_800);
  incrLocalQuotaCounter(tpdKey, safeTokens, 172_800);

  if (
    process.env.NODE_ENV === "test" ||
    Boolean(process.env.NODE_TEST_CONTEXT)
  ) {
    return;
  }

  scheduleBackgroundTask(
    (async () => {
      try {
        const redis = await getUpstashRedisClient();
        if (!redis) return;
        const ops: Promise<unknown>[] = [
          redis
            .incr(rpmKey)
            .then((v) =>
              v === 1 ? redis.expire(rpmKey, 120).catch(() => {}) : undefined,
            ),
          redis
            .incr(rpdKey)
            .then((v) =>
              v === 1
                ? redis.expire(rpdKey, 172_800).catch(() => {})
                : undefined,
            ),
        ];
        if (safeTokens > 0) {
          ops.push(
            redis
              .incrby(tpmKey, safeTokens)
              .then((v) =>
                v === safeTokens
                  ? redis.expire(tpmKey, 120).catch(() => {})
                  : undefined,
              ),
            redis
              .incrby(tpdKey, safeTokens)
              .then((v) =>
                v === safeTokens
                  ? redis.expire(tpdKey, 172_800).catch(() => {})
                  : undefined,
              ),
          );
        }
        await Promise.allSettled(ops);
      } catch {
        // Non-fatal quota write failure
      }
    })(),
  );
}

export interface LiveModelQuotaSnapshot {
  provider: LlmProviderName;
  model: string;
  label: string;
  writeSafe: boolean;
  used: {
    tpm: number;
    rpm: number;
    rpd: number;
    tpd: number;
  };
  limits: ModelQuotaLimits;
  utilization: {
    tpmPct: number | null;
    rpmPct: number | null;
    rpdPct: number | null;
    tpdPct: number | null;
  };
  wouldRotate: boolean;
  blockReason: QuotaEvaluation["blockReason"];
}

/**
 * Loads current TPM/RPM/RPD/TPD counters for all tracked models in a single Redis MGET
 * for `/admin/usage`.
 */
export async function getLiveModelQuotaSnapshots(
  now: Date = new Date(),
): Promise<LiveModelQuotaSnapshot[]> {
  const keys = getAllTrackedQuotaCounterKeys(now);
  const quotaMap: Record<string, number> = {};

  const redis = await getUpstashRedisClient().catch(() => null);
  if (redis && keys.length > 0) {
    try {
      const vals = await redis.mget<unknown[]>(...keys);
      keys.forEach((key, idx) => {
        const raw = vals?.[idx];
        const parsed = typeof raw === "number" ? raw : Number(raw ?? 0);
        if (Number.isFinite(parsed) && parsed > 0) {
          quotaMap[key] = Math.round(parsed);
        }
      });
    } catch {
      // Fallback to local mirror
    }
  }

  return TRACKED_QUOTA_MODELS.map((item) => {
    const evalRes = evaluateCandidateQuota(
      item.provider,
      item.model,
      0,
      quotaMap,
      now,
    );
    return {
      provider: item.provider,
      model: item.model,
      label: item.label,
      writeSafe: item.writeSafe,
      used: evalRes.used,
      limits: evalRes.limits,
      utilization: evalRes.utilization,
      wouldRotate: !evalRes.allowed,
      blockReason: evalRes.blockReason,
    };
  });
}

/** @internal test hook to clear local quota counters */
export function clearLocalQuotaCountersForTests(): void {
  localQuotaCounters.clear();
}
