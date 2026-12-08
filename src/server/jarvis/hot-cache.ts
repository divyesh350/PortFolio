/**
 * @file hot-cache.ts
 * @description Upstash Redis hot cache for JARVIS turn startup context.
 *              Fetches active persona, compact user profile (habits, today habit overview,
 *              pending task counts, goals, schedules, debt paise), decrypted provider keys,
 *              singleton JarvisSettings (including `assistantName`), rolling summary,
 *              Murf usage/cooldown, and all routed model cooldown keys in a single Redis
 *              MGET, invalidating on mutations.
 *
 * @responsibilities
 * - Load persona, extended compact profile JSON, provider keys, settings, rolling summary,
 *   Murf monthly usage/cooldown, and model cooldown keys in one Redis MGET.
 * - Backfill only missing core slots with a 10-minute TTL without logging secret values.
 * - Provide targeted invalidation helpers for persona, profile, keys, and settings.
 * - Support Redis and loader overrides for database-free unit testing.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Prisma client for batch ProviderSecret lookup
 * - src/server/crypto/provider-encryption.ts: AES-256-GCM decryption
 * - src/server/jarvis/circuit-breaker.ts: Shared Upstash Redis client + getCooldownKey
 * - src/server/jarvis/persona-repository.ts: Active persona fallback
 * - src/server/jarvis/profile-repository.ts: User profile snapshot fallback
 * - src/server/jarvis/finance-repository.ts: Live loan paise computation
 * - src/server/jarvis/habit-repository.ts: Batched today habits overview
 * - src/server/jarvis/task-repository.ts: Pending/completed task summary
 * - src/server/jarvis/voice-settings-repository.ts: JarvisSettings fallback & parser
 * - src/server/jarvis/graph/rolling-summary.ts: Rolling summary Redis key & cap
 * - src/server/jarvis/voice/tts-router.ts: Murf monthly usage Redis key
 * - src/server/jarvis/router/model-factory.ts: Active routed cooldown key list
 * - src/server/jarvis/usage-log.ts: getIstDateKey
 *
 * @usedBy
 * - src/server/jarvis/chat-service.ts
 * - src/server/jarvis/voice-settings-repository.ts
 * - src/server/jarvis/persona-repository.ts
 * - src/server/jarvis/profile-repository.ts
 * - src/server/jarvis/finance-repository.ts
 * - src/server/jarvis/habit-repository.ts
 * - src/server/jarvis/task-repository.ts
 * - src/server/jarvis/proposal-repository.ts
 * - src/server/jarvis/provider-secret-service.ts
 * - src/server/actions/jarvis-phase2.actions.ts
 * - src/server/actions/settings.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { decryptSecret } from "@/server/crypto/provider-encryption";
import { getPrisma } from "@/server/db/prisma";
import { getCooldownKey, getUpstashRedisClient } from "./circuit-breaker";
import {
  computeLoanTotalsInTx,
  type FinancePrismaClient,
  type LoanTotalsSnapshot,
} from "./finance-repository";
import {
  JARVIS_ROLLING_SUMMARY_KEY,
  MAX_ROLLING_SUMMARY_CHARS,
} from "./graph/rolling-summary";
import {
  getTodayHabitsOverview,
  type HabitItemStatus,
} from "./habit-repository";
import { getActivePersona, type PersonaConfigItem } from "./persona-repository";
import { listPersonaRules } from "./persona-rules-repository";
import {
  getUserProfileSnapshot,
  type HabitDefinitionRecord,
  type LifeGoalRecord,
  type ScheduleWindowRecord,
  type UserProfileSnapshot,
} from "./profile-repository";
import {
  AI_PROVIDERS,
  INTEGRATION_ENV_MAP,
  INTEGRATION_SECRET_KINDS,
  PROVIDER_ENV_MAP,
  type AiProvider,
  type IntegrationSecretKind,
} from "./provider-secret-service";
import { getAllRoutedCandidateCooldownKeys } from "./router/model-factory";
import { getAllTrackedQuotaCounterKeys } from "./router/quota-rotator";
import { getTodayTasksSummary } from "./task-repository";
import { getIstDateKey } from "./usage-log";
import { getMurfMonthlyUsageRedisKey } from "./voice/tts-router";
import {
  DEFAULT_JARVIS_SETTINGS,
  getJarvisSettings,
  parseJarvisSettingsRecord,
  type JarvisSettingsRecord,
} from "./voice-settings-repository";

export const JARVIS_HOT_PERSONA_KEY = "jarvis:hot:persona:v1";
export const JARVIS_HOT_PROFILE_KEY = "jarvis:hot:profile:v1";
export const JARVIS_HOT_KEYS_KEY = "jarvis:hot:keys:v1";
export const JARVIS_HOT_SETTINGS_KEY = "jarvis:hot:settings:v1";
export const JARVIS_HOT_RULES_KEY = "jarvis:hot:rules:v1";
export const HOT_CACHE_TTL_SECONDS = 600;

export type HotCachedKeyName = AiProvider | IntegrationSecretKind;
export type CachedProviderKeys = Record<HotCachedKeyName, string | null>;

export const HOT_KEY_NAMES: readonly HotCachedKeyName[] = [
  ...AI_PROVIDERS,
  ...INTEGRATION_SECRET_KINDS,
];

const HOT_KEY_ENV_MAP: Record<HotCachedKeyName, string> = {
  ...PROVIDER_ENV_MAP,
  ...INTEGRATION_ENV_MAP,
};

export interface HotCacheRedisClient {
  mget<TData extends unknown[] = unknown[]>(...keys: string[]): Promise<TData>;
  set(key: string, value: unknown, opts?: { ex: number }): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
}

export interface CompactEntityIndexEntry {
  id: string;
  title: string;
  status: string;
  parentTitle?: string | null;
}

export interface CompactEntityIndex {
  tasks: CompactEntityIndexEntry[];
  projects: CompactEntityIndexEntry[];
  goals: CompactEntityIndexEntry[];
  habits: CompactEntityIndexEntry[];
}

export interface CompactProfileCachePayload {
  goals: LifeGoalRecord[];
  habits: HabitDefinitionRecord[];
  scheduleWindows: ScheduleWindowRecord[];
  isEmpty: boolean;
  missingSlots: string[];
  debtPaidPaise: number;
  debtRemainingPaise: number | null;
  debtPrincipalPaise: number | null;
  percentPaid: number | null;
  loanConfigured: boolean;
  todayHabitsOverview?: HabitItemStatus[];
  habitsIstDate?: string;
  pendingTaskCounts?: {
    pendingCount: number;
    completedCount: number;
  };
  loanKpi?: LoanTotalsSnapshot;
  /** Life OS: active goal titles with rollup percent (Milestone 4) */
  lifeOsGoals?: Array<{ title: string; progressPct: number; horizon: string }>;
  /** Life OS: active workspace project titles (Milestone 4) */
  lifeOsProjectTitles?: string[];
  /** JARVIS v8: compact entity index for fuzzy lookup without extra DB queries */
  entityIndex?: CompactEntityIndex;
}

export interface LearnedPersonaRuleItem {
  id: string;
  ruleText: string;
  scope: string;
}

export interface HotJarvisTurnContext {
  persona: PersonaConfigItem;
  profileSnapshot: UserProfileSnapshot;
  compactProfile: CompactProfileCachePayload;
  providerKeys: CachedProviderKeys;
  settings: JarvisSettingsRecord;
  personaRules?: LearnedPersonaRuleItem[];
  rollingSummary?: string | null;
  murfUsageChars?: number;
  murfCoolingDown?: boolean;
  cooldownMap?: Record<string, boolean>;
  quotaMap?: Record<string, number>;
  cacheStatus: "disabled" | "hit" | "partial" | "miss";
}

export interface LoadHotContextOptions {
  redis?: HotCacheRedisClient | null;
  loadPersona?: () => Promise<PersonaConfigItem>;
  loadProfile?: () => Promise<CompactProfileCachePayload>;
  loadKeys?: () => Promise<CachedProviderKeys>;
  loadSettings?: () => Promise<JarvisSettingsRecord>;
  loadRules?: () => Promise<LearnedPersonaRuleItem[]>;
}

function isTestRuntime(): boolean {
  return (
    process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT)
  );
}

async function resolveRedisForHotCache(
  redisOverride?: HotCacheRedisClient | null,
): Promise<HotCacheRedisClient | null> {
  if (redisOverride !== undefined) {
    return redisOverride;
  }
  if (isTestRuntime() && !process.env.UPSTASH_REDIS_REST_URL) {
    return null;
  }
  try {
    return (await getUpstashRedisClient()) as HotCacheRedisClient | null;
  } catch {
    return null;
  }
}

function parseJsonValue<T>(raw: unknown): T | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }
  if (typeof raw === "object") {
    return raw as T;
  }
  return null;
}

function reviveDate(value: unknown): Date {
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date(0);
}

function parseCachedPersona(raw: unknown): PersonaConfigItem | null {
  const obj = parseJsonValue<Record<string, unknown>>(raw);
  if (
    !obj ||
    typeof obj.id !== "string" ||
    typeof obj.version !== "number" ||
    typeof obj.systemPrompt !== "string"
  ) {
    return null;
  }

  return {
    id: obj.id,
    version: obj.version,
    systemPrompt: obj.systemPrompt,
    changeSummary:
      typeof obj.changeSummary === "string" ? obj.changeSummary : "",
    isActive: Boolean(obj.isActive),
    createdAt: reviveDate(obj.createdAt),
  };
}

function parseCachedRules(raw: unknown): LearnedPersonaRuleItem[] | null {
  const arr = parseJsonValue<unknown[]>(raw);
  if (!Array.isArray(arr)) return null;
  return arr
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === "object"),
    )
    .map((item) => ({
      id: typeof item.id === "string" ? item.id : "",
      ruleText: typeof item.ruleText === "string" ? item.ruleText : "",
      scope: typeof item.scope === "string" ? item.scope : "global",
    }))
    .filter((item) => Boolean(item.id && item.ruleText));
}

function parseEntityIndexEntries(raw: unknown): CompactEntityIndexEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === "object"),
    )
    .map((item) => ({
      id: typeof item.id === "string" ? item.id : "",
      title: typeof item.title === "string" ? item.title : "",
      status: typeof item.status === "string" ? item.status : "active",
      parentTitle:
        typeof item.parentTitle === "string" ? item.parentTitle : null,
    }))
    .filter((item) => Boolean(item.id && item.title));
}

function parseEntityIndex(raw: unknown): CompactEntityIndex | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  return {
    tasks: parseEntityIndexEntries(obj.tasks),
    projects: parseEntityIndexEntries(obj.projects),
    goals: parseEntityIndexEntries(obj.goals),
    habits: parseEntityIndexEntries(obj.habits),
  };
}

function parseCachedProfile(raw: unknown): CompactProfileCachePayload | null {
  const obj = parseJsonValue<Record<string, unknown>>(raw);
  if (
    !obj ||
    !Array.isArray(obj.goals) ||
    !Array.isArray(obj.habits) ||
    !Array.isArray(obj.scheduleWindows) ||
    typeof obj.debtPaidPaise !== "number"
  ) {
    return null;
  }

  const goals = (obj.goals as Array<Record<string, unknown>>).map((g) => ({
    id: String(g.id ?? ""),
    title: String(g.title ?? ""),
    kind: String(g.kind ?? ""),
    target: typeof g.target === "number" ? g.target : null,
    current: typeof g.current === "number" ? g.current : null,
    unit: typeof g.unit === "string" ? g.unit : null,
    note: typeof g.note === "string" ? g.note : null,
    createdAt: reviveDate(g.createdAt),
    updatedAt: reviveDate(g.updatedAt),
  }));

  const habits = (obj.habits as Array<Record<string, unknown>>).map((h) => ({
    id: String(h.id ?? ""),
    name: String(h.name ?? ""),
    description: typeof h.description === "string" ? h.description : null,
    targetDays: typeof h.targetDays === "number" ? h.targetDays : 7,
    isActive: Boolean(h.isActive),
    sortOrder: typeof h.sortOrder === "number" ? h.sortOrder : 0,
    createdAt: reviveDate(h.createdAt),
    updatedAt: reviveDate(h.updatedAt),
  }));

  const scheduleWindows = (
    obj.scheduleWindows as Array<Record<string, unknown>>
  ).map((w) => ({
    id: String(w.id ?? ""),
    name: String(w.name ?? ""),
    kind: String(w.kind ?? ""),
    weekdays: Array.isArray(w.weekdays) ? w.weekdays.map(String) : [],
    startTime: String(w.startTime ?? ""),
    endTime: typeof w.endTime === "string" ? w.endTime : null,
    isActive: Boolean(w.isActive),
    isPaused: typeof w.isPaused === "boolean" ? w.isPaused : undefined,
    voiceBriefing:
      typeof w.voiceBriefing === "boolean" ? w.voiceBriefing : undefined,
    rationale: typeof w.rationale === "string" ? w.rationale : null,
    lastRunAt: w.lastRunAt ? reviveDate(w.lastRunAt) : null,
    lastRunStatus: typeof w.lastRunStatus === "string" ? w.lastRunStatus : null,
    createdAt: reviveDate(w.createdAt),
    updatedAt: reviveDate(w.updatedAt),
  }));

  const missingSlots = Array.isArray(obj.missingSlots)
    ? obj.missingSlots.filter((s): s is string => typeof s === "string")
    : [];

  const todayHabitsOverview = Array.isArray(obj.todayHabitsOverview)
    ? (obj.todayHabitsOverview as Array<Record<string, unknown>>).map(
        (item) => ({
          name: String(item.name ?? ""),
          description:
            typeof item.description === "string" ? item.description : null,
          targetDays: typeof item.targetDays === "number" ? item.targetDays : 7,
          completedToday: Boolean(item.completedToday),
          streak: typeof item.streak === "number" ? item.streak : 0,
          notes: typeof item.notes === "string" ? item.notes : null,
        }),
      )
    : undefined;

  const habitsIstDate =
    typeof obj.habitsIstDate === "string" ? obj.habitsIstDate : undefined;

  const rawTaskCounts = obj.pendingTaskCounts;
  const pendingTaskCounts =
    rawTaskCounts &&
    typeof rawTaskCounts === "object" &&
    !Array.isArray(rawTaskCounts)
      ? {
          pendingCount:
            typeof (rawTaskCounts as { pendingCount?: unknown })
              .pendingCount === "number"
              ? (rawTaskCounts as { pendingCount: number }).pendingCount
              : 0,
          completedCount:
            typeof (rawTaskCounts as { completedCount?: unknown })
              .completedCount === "number"
              ? (rawTaskCounts as { completedCount: number }).completedCount
              : 0,
        }
      : undefined;

  const rawLoanKpi = obj.loanKpi;
  const loanKpi =
    rawLoanKpi && typeof rawLoanKpi === "object" && !Array.isArray(rawLoanKpi)
      ? (rawLoanKpi as LoanTotalsSnapshot)
      : undefined;

  const entityIndex = parseEntityIndex(obj.entityIndex);

  return {
    goals,
    habits,
    scheduleWindows,
    isEmpty: Boolean(obj.isEmpty),
    missingSlots,
    debtPaidPaise: obj.debtPaidPaise,
    debtRemainingPaise:
      typeof obj.debtRemainingPaise === "number"
        ? obj.debtRemainingPaise
        : null,
    debtPrincipalPaise:
      typeof obj.debtPrincipalPaise === "number"
        ? obj.debtPrincipalPaise
        : null,
    percentPaid: typeof obj.percentPaid === "number" ? obj.percentPaid : null,
    loanConfigured: Boolean(obj.loanConfigured),
    ...(todayHabitsOverview !== undefined ? { todayHabitsOverview } : {}),
    ...(habitsIstDate !== undefined ? { habitsIstDate } : {}),
    ...(pendingTaskCounts !== undefined ? { pendingTaskCounts } : {}),
    ...(loanKpi !== undefined ? { loanKpi } : {}),
    ...(Array.isArray(obj.lifeOsGoals)
      ? {
          lifeOsGoals: (obj.lifeOsGoals as Array<Record<string, unknown>>)
            .filter(
              (g) =>
                typeof g.title === "string" &&
                typeof g.progressPct === "number",
            )
            .map((g) => ({
              title: String(g.title),
              progressPct: Number(g.progressPct),
              horizon: typeof g.horizon === "string" ? g.horizon : "yearly",
            })),
        }
      : {}),
    ...(Array.isArray(obj.lifeOsProjectTitles)
      ? {
          lifeOsProjectTitles: (obj.lifeOsProjectTitles as unknown[]).filter(
            (t): t is string => typeof t === "string",
          ),
        }
      : {}),
    ...(entityIndex !== undefined ? { entityIndex } : {}),
  };
}

function parseCachedKeys(raw: unknown): CachedProviderKeys | null {
  const obj = parseJsonValue<Record<string, unknown>>(raw);
  if (!obj) return null;

  const result = {} as CachedProviderKeys;
  for (const name of HOT_KEY_NAMES) {
    if (!(name in obj)) {
      return null;
    }
    const val = obj[name];
    if (val !== null && typeof val !== "string") {
      return null;
    }
    result[name] = val;
  }

  return result;
}

async function loadCompactProfileFromDb(): Promise<CompactProfileCachePayload> {
  const prisma = getPrisma() as unknown as FinancePrismaClient;
  const [snapshot, loan, todayHabitsOverview, tasksSummary] = await Promise.all(
    [
      getUserProfileSnapshot(),
      computeLoanTotalsInTx(prisma),
      getTodayHabitsOverview().catch(() => [] as HabitItemStatus[]),
      getTodayTasksSummary().catch(() => ({
        pendingCount: 0,
        completedCount: 0,
        tasks: [],
      })),
    ],
  );

  const lifeOsFields = await loadLifeOsHotCacheFields(
    tasksSummary.tasks,
    snapshot.habits,
  );

  return {
    goals: snapshot.goals,
    habits: snapshot.habits,
    scheduleWindows: snapshot.scheduleWindows,
    isEmpty: snapshot.isEmpty,
    missingSlots: snapshot.missingSlots,
    debtPaidPaise: loan.paidPaise,
    debtRemainingPaise: loan.remainingPaise,
    debtPrincipalPaise: loan.totalPrincipalPaise,
    percentPaid: loan.percentPaid,
    loanConfigured: loan.isConfigured,
    todayHabitsOverview,
    habitsIstDate: getIstDateKey(),
    pendingTaskCounts: {
      pendingCount: tasksSummary.pendingCount,
      completedCount: tasksSummary.completedCount,
    },
    loanKpi: loan,
    ...lifeOsFields,
  };
}

/**
 * Loads active Life OS goal titles with rollup %, project titles, and compact entityIndex for hot cache.
 */
async function loadLifeOsHotCacheFields(
  tasks: Array<{
    id: string;
    title: string;
    status: string;
    workspaceProjectId?: string | null;
  }> = [],
  habits: HabitDefinitionRecord[] = [],
): Promise<
  Pick<
    CompactProfileCachePayload,
    "lifeOsGoals" | "lifeOsProjectTitles" | "entityIndex"
  >
> {
  try {
    const { listGoalsTree } = await import("./life-os/life-os-service");
    const { listWorkspaceProjects } =
      await import("./life-os/life-os-repository");
    const [tree, projects] = await Promise.all([
      listGoalsTree({ horizon: null, areaId: null }).catch(() => ({
        goals: [],
        flatGoals: [],
        areas: [],
      })),
      listWorkspaceProjects({}).catch(() => []),
    ]);
    const activeProjects = projects.filter(
      (p) => !p.status || p.status === "active",
    );
    const projectTitleById = new Map(projects.map((p) => [p.id, p.title]));
    const lifeOsGoals = tree.flatGoals
      .filter((g) => g.status === "active" || g.status === "on_track")
      .slice(0, 12)
      .map((g) => ({
        title: g.title,
        progressPct: g.progressPct,
        horizon: g.horizon,
      }));
    const lifeOsProjectTitles = activeProjects.slice(0, 12).map((p) => p.title);
    const entityIndex: CompactEntityIndex = {
      tasks: tasks.slice(0, 35).map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        parentTitle: t.workspaceProjectId
          ? (projectTitleById.get(t.workspaceProjectId) ?? null)
          : null,
      })),
      projects: projects.slice(0, 25).map((p) => ({
        id: p.id,
        title: p.title,
        status: p.status,
      })),
      goals: tree.flatGoals.slice(0, 25).map((g) => ({
        id: g.id,
        title: g.title,
        status: g.status,
        parentTitle: g.parentGoalTitle ?? null,
      })),
      habits: habits.slice(0, 25).map((h) => ({
        id: h.id,
        title: h.name,
        status: h.isActive ? "active" : "inactive",
      })),
    };
    return { lifeOsGoals, lifeOsProjectTitles, entityIndex };
  } catch {
    return {};
  }
}

/**
 * Resolves provider API keys from DB ciphertext and env fallbacks in one Postgres query.
 * Never logs key material.
 */
async function loadProviderKeysFromDbAndEnv(): Promise<CachedProviderKeys> {
  const result = {} as CachedProviderKeys;
  for (const name of HOT_KEY_NAMES) {
    result[name] = process.env[HOT_KEY_ENV_MAP[name]]?.trim() || null;
  }

  try {
    const prisma = getPrisma();
    const rows = await prisma.providerSecret.findMany({
      where: { provider: { in: [...HOT_KEY_NAMES] } },
      select: {
        provider: true,
        ciphertext: true,
        iv: true,
        authTag: true,
      },
    });

    for (const row of rows) {
      if (!HOT_KEY_NAMES.includes(row.provider as HotCachedKeyName)) continue;
      if (!row.ciphertext || !row.iv || !row.authTag) continue;
      try {
        const decrypted = decryptSecret({
          ciphertext: row.ciphertext,
          iv: row.iv,
          authTag: row.authTag,
        });
        if (decrypted) {
          result[row.provider as HotCachedKeyName] = decrypted;
        }
      } catch {
        // Keep environment fallback without logging secret material.
      }
    }
  } catch {
    // Keep environment fallback if DB query is temporarily unavailable.
  }

  return result;
}

export function compactProfileToSnapshot(
  compact: CompactProfileCachePayload,
): UserProfileSnapshot {
  return {
    goals: compact.goals,
    habits: compact.habits,
    scheduleWindows: compact.scheduleWindows,
    isEmpty: compact.isEmpty,
    missingSlots: compact.missingSlots,
  };
}

export function compactProfileToLoanTotals(
  compact: CompactProfileCachePayload,
): LoanTotalsSnapshot {
  const toRupees = (paise: number) => Math.round(paise) / 100;
  return {
    isConfigured: compact.loanConfigured,
    totalPrincipalPaise: compact.debtPrincipalPaise,
    paidPaise: compact.debtPaidPaise,
    remainingPaise: compact.debtRemainingPaise,
    totalPrincipalRupees:
      compact.debtPrincipalPaise !== null
        ? toRupees(compact.debtPrincipalPaise)
        : null,
    paidRupees: toRupees(compact.debtPaidPaise),
    remainingRupees:
      compact.debtRemainingPaise !== null
        ? toRupees(compact.debtRemainingPaise)
        : null,
    percentPaid: compact.percentPaid,
  };
}

/**
 * Loads persona, extended compact profile, decrypted provider keys, JarvisSettings,
 * rolling summary, Murf usage/cooldown, and all routed model cooldowns in one Redis MGET,
 * reading Neon only for cache misses or when Redis is unconfigured.
 */
export async function loadJarvisTurnHotContext(
  options?: LoadHotContextOptions,
): Promise<HotJarvisTurnContext> {
  const loadPersonaFn = options?.loadPersona ?? getActivePersona;
  const loadProfileFn = options?.loadProfile ?? loadCompactProfileFromDb;
  const loadKeysFn = options?.loadKeys ?? loadProviderKeysFromDbAndEnv;
  const loadSettingsFn =
    options?.loadSettings ??
    (isTestRuntime() &&
    (options?.loadPersona || options?.loadProfile || options?.loadKeys)
      ? async () => ({ ...DEFAULT_JARVIS_SETTINGS })
      : () => getJarvisSettings());
  const loadRulesFn =
    options?.loadRules ??
    (isTestRuntime() &&
    (options?.loadPersona || options?.loadProfile || options?.loadKeys)
      ? async () => []
      : () =>
          listPersonaRules({ activeOnly: true })
            .then((rows) =>
              rows.map((r) => ({
                id: r.id,
                ruleText: r.ruleText,
                scope: r.scope,
              })),
            )
            .catch(() => []));

  const redis = await resolveRedisForHotCache(options?.redis);

  if (!redis) {
    const [persona, compactProfile, providerKeys, settings, personaRules] =
      await Promise.all([
        loadPersonaFn(),
        loadProfileFn(),
        loadKeysFn(),
        loadSettingsFn(),
        loadRulesFn(),
      ]);

    return {
      persona,
      profileSnapshot: compactProfileToSnapshot(compactProfile),
      compactProfile,
      providerKeys,
      settings,
      personaRules,
      cacheStatus: "disabled",
    };
  }

  let cachedPersona: PersonaConfigItem | null = null;
  let cachedProfile: CompactProfileCachePayload | null = null;
  let cachedKeys: CachedProviderKeys | null = null;
  let cachedSettings: JarvisSettingsRecord | null = null;
  let cachedRules: LearnedPersonaRuleItem[] | null = null;
  let rollingSummary: string | null = null;
  let murfUsageChars = 0;
  let murfCoolingDown = false;
  const cooldownMap: Record<string, boolean> = {};
  const quotaMap: Record<string, number> = {};

  const murfUsageKey = getMurfMonthlyUsageRedisKey();
  const murfCooldownKey = getCooldownKey("murf", "tts");
  const candidateCooldownKeys = getAllRoutedCandidateCooldownKeys();
  const quotaCounterKeys = getAllTrackedQuotaCounterKeys();

  try {
    const rawValues = await redis.mget<unknown[]>(
      JARVIS_HOT_PERSONA_KEY,
      JARVIS_HOT_PROFILE_KEY,
      JARVIS_HOT_KEYS_KEY,
      JARVIS_HOT_SETTINGS_KEY,
      JARVIS_ROLLING_SUMMARY_KEY,
      JARVIS_HOT_RULES_KEY,
      murfUsageKey,
      murfCooldownKey,
      ...candidateCooldownKeys,
      ...quotaCounterKeys,
    );

    const [
      rawPersona,
      rawProfile,
      rawKeys,
      rawSettings,
      rawRollingSummary,
      rawRules,
      rawMurfUsage,
      rawMurfCooldown,
      ...tailValues
    ] = rawValues ?? [];

    const rawCandidateCooldowns = tailValues.slice(
      0,
      candidateCooldownKeys.length,
    );
    const rawQuotaValues = tailValues.slice(candidateCooldownKeys.length);

    cachedPersona = parseCachedPersona(rawPersona);
    cachedProfile = parseCachedProfile(rawProfile);
    cachedKeys = parseCachedKeys(rawKeys);
    cachedSettings = parseJarvisSettingsRecord(parseJsonValue(rawSettings));
    cachedRules = parseCachedRules(rawRules);

    if (
      typeof rawRollingSummary === "string" &&
      rawRollingSummary.trim().length > 0
    ) {
      rollingSummary = rawRollingSummary
        .trim()
        .slice(0, MAX_ROLLING_SUMMARY_CHARS);
    }

    const parsedMurfUsage =
      typeof rawMurfUsage === "number"
        ? rawMurfUsage
        : Number(rawMurfUsage ?? 0);
    murfUsageChars =
      Number.isFinite(parsedMurfUsage) && parsedMurfUsage > 0
        ? Math.round(parsedMurfUsage)
        : 0;
    murfCoolingDown = Boolean(rawMurfCooldown);

    candidateCooldownKeys.forEach((key, idx) => {
      cooldownMap[key] = Boolean(rawCandidateCooldowns[idx]);
    });
    quotaCounterKeys.forEach((key, idx) => {
      const rawVal = rawQuotaValues[idx];
      const parsed = typeof rawVal === "number" ? rawVal : Number(rawVal ?? 0);
      if (Number.isFinite(parsed) && parsed > 0) {
        quotaMap[key] = Math.round(parsed);
      }
    });
  } catch {
    // Fall back gracefully to direct DB reads if Redis MGET fails.
  }

  const hits = [
    cachedPersona,
    cachedProfile,
    cachedKeys,
    cachedSettings,
  ].filter(Boolean).length;
  const cacheStatus: HotJarvisTurnContext["cacheStatus"] =
    hits === 4 ? "hit" : hits > 0 ? "partial" : "miss";

  const [persona, compactProfile, providerKeys, settings, personaRules] =
    await Promise.all([
      cachedPersona ? Promise.resolve(cachedPersona) : loadPersonaFn(),
      cachedProfile ? Promise.resolve(cachedProfile) : loadProfileFn(),
      cachedKeys ? Promise.resolve(cachedKeys) : loadKeysFn(),
      cachedSettings ? Promise.resolve(cachedSettings) : loadSettingsFn(),
      cachedRules !== null ? Promise.resolve(cachedRules) : loadRulesFn(),
    ]);

  const backfillTasks: Promise<unknown>[] = [];
  if (!cachedPersona) {
    backfillTasks.push(
      redis
        .set(JARVIS_HOT_PERSONA_KEY, persona, { ex: HOT_CACHE_TTL_SECONDS })
        .catch(() => {}),
    );
  }
  if (!cachedProfile) {
    backfillTasks.push(
      redis
        .set(JARVIS_HOT_PROFILE_KEY, compactProfile, {
          ex: HOT_CACHE_TTL_SECONDS,
        })
        .catch(() => {}),
    );
  }
  if (!cachedKeys) {
    backfillTasks.push(
      redis
        .set(JARVIS_HOT_KEYS_KEY, providerKeys, { ex: HOT_CACHE_TTL_SECONDS })
        .catch(() => {}),
    );
  }
  if (!cachedSettings) {
    backfillTasks.push(
      redis
        .set(JARVIS_HOT_SETTINGS_KEY, settings, { ex: HOT_CACHE_TTL_SECONDS })
        .catch(() => {}),
    );
  }
  if (cachedRules === null) {
    backfillTasks.push(
      redis
        .set(JARVIS_HOT_RULES_KEY, personaRules, { ex: HOT_CACHE_TTL_SECONDS })
        .catch(() => {}),
    );
  }

  if (backfillTasks.length > 0) {
    await Promise.all(backfillTasks);
  }

  return {
    persona,
    profileSnapshot: compactProfileToSnapshot(compactProfile),
    compactProfile,
    providerKeys,
    settings,
    personaRules,
    rollingSummary,
    murfUsageChars,
    murfCoolingDown,
    cooldownMap,
    quotaMap,
    cacheStatus,
  };
}

async function deleteHotKeys(
  keys: string[],
  redisOverride?: HotCacheRedisClient | null,
): Promise<void> {
  const redis = await resolveRedisForHotCache(redisOverride);
  if (!redis || keys.length === 0) return;

  try {
    await redis.del(...keys);
  } catch {
    // Non-fatal: cache TTL bounds staleness to 10 minutes.
  }
}

export async function invalidatePersonaHotCache(
  redisOverride?: HotCacheRedisClient | null,
): Promise<void> {
  await deleteHotKeys([JARVIS_HOT_PERSONA_KEY], redisOverride);
}

export async function invalidateProfileHotCache(
  redisOverride?: HotCacheRedisClient | null,
): Promise<void> {
  await deleteHotKeys([JARVIS_HOT_PROFILE_KEY], redisOverride);
  await import("./state-snapshot-service")
    .then((m) => m.invalidateAuthoritativeState())
    .catch(() => {});
}

export async function invalidateKeysHotCache(
  redisOverride?: HotCacheRedisClient | null,
): Promise<void> {
  await deleteHotKeys([JARVIS_HOT_KEYS_KEY], redisOverride);
}

export async function invalidateSettingsHotCache(
  redisOverride?: HotCacheRedisClient | null,
): Promise<void> {
  await deleteHotKeys([JARVIS_HOT_SETTINGS_KEY], redisOverride);
}

export async function invalidateRulesHotCache(
  redisOverride?: HotCacheRedisClient | null,
): Promise<void> {
  await deleteHotKeys([JARVIS_HOT_RULES_KEY], redisOverride);
}

export async function invalidateAllJarvisHotCache(
  redisOverride?: HotCacheRedisClient | null,
): Promise<void> {
  await deleteHotKeys(
    [
      JARVIS_HOT_PERSONA_KEY,
      JARVIS_HOT_PROFILE_KEY,
      JARVIS_HOT_KEYS_KEY,
      JARVIS_HOT_SETTINGS_KEY,
      JARVIS_HOT_RULES_KEY,
    ],
    redisOverride,
  );
}
