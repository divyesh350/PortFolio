/**
 * @file voice-settings-repository.ts
 * @description Single-row persistence layer for JarvisSettings (voice preferences,
 *              live-call auto-send, LangGraph orchestration settings, Murf quota controls,
 *              and per-provider LLM model overrides).
 *
 * @responsibilities
 * - Load singleton `JarvisSettings` with safe defaults for empty DB or unit test mocks.
 * - Update voice settings, Murf quota / Edge twin pairing, manual model overrides,
 *   and JARVIS v4 orchestration controls without clobbering unrelated columns.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Database client
 * - src/server/jarvis/router-config.ts: ModelPreferences
 *
 * @usedBy
 * - src/server/jarvis/voice-service.ts
 * - src/server/jarvis/llm-router.ts
 * - src/server/jarvis/chat-service.ts
 * - src/server/actions/settings.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import {
  DEFAULT_ASSISTANT_NAME,
  resolveAssistantName,
  validateAssistantNameInput,
} from "@/lib/assistant-name";
import { getPrisma, isPrismaMissingSchemaError } from "@/server/db/prisma";

const SETTINGS_CACHE_TTL_MS = 30_000;
const LEGACY_JARVIS_SETTINGS_SELECT = {
  id: true,
  activeVoiceProvider: true,
  activeVoiceId: true,
  voiceCallAutoSend: true,
  modelPreferences: true,
  orchestrationMode: true,
  maxParallelAgents: true,
  ragTopK: true,
  murfMonthlyCharCap: true,
  reserveMurfForLiveCall: true,
  pairedEdgeVoiceId: true,
  systemJobStates: true,
  jobScoutConfig: true,
  createdAt: true,
  updatedAt: true,
} as const;

let cachedDefaultSettings: {
  value: JarvisSettingsRecord;
  expiresAt: number;
} | null = null;
let legacySettingsColumnsOnly = false;

export function clearJarvisSettingsCache(): void {
  cachedDefaultSettings = null;
}
import {
  BROWSERLESS_REGIONS,
  DEFAULT_BROWSER_MONTHLY_UNIT_CAP,
  DEFAULT_BROWSER_SESSION_MINUTES,
  DEFAULT_BROWSERLESS_REGION,
  DEFAULT_PLACES_AUTH_MODE,
  PLACES_AUTH_MODES,
  type BrowserlessRegion,
  type PlacesAuthMode,
} from "./browser/constants";
import type { ModelPreferences } from "./router-config";

function normalizeBrowserlessRegion(raw: unknown): BrowserlessRegion {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return BROWSERLESS_REGIONS.includes(value as BrowserlessRegion)
    ? (value as BrowserlessRegion)
    : DEFAULT_BROWSERLESS_REGION;
}

function normalizePlacesAuthMode(raw: unknown): PlacesAuthMode {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return PLACES_AUTH_MODES.includes(value as PlacesAuthMode)
    ? (value as PlacesAuthMode)
    : DEFAULT_PLACES_AUTH_MODE;
}

export type VoiceProvider = "murf" | "edge";
export type OrchestrationMode = "auto" | "manual";

export interface SystemJobStates {
  memoryCompactorPaused: boolean;
  jobScoutPaused: boolean;
  proactiveNudgesPaused: boolean;
  selfTrainerPaused?: boolean;
}

export interface JobScoutConfig {
  targetRoles: string[];
  locations: string[];
  minMatchScore: number;
  dailyMaxQueued: number;
}

export const DEFAULT_SYSTEM_JOB_STATES: SystemJobStates = {
  memoryCompactorPaused: false,
  jobScoutPaused: false,
  proactiveNudgesPaused: false,
  selfTrainerPaused: false,
};

export const DEFAULT_JOB_SCOUT_CONFIG: JobScoutConfig = {
  targetRoles: [
    "Full Stack Engineer",
    "AI Engineer",
    "GenAI Engineer",
    "Next.js Engineer",
  ],
  locations: ["Bengaluru", "Remote India"],
  minMatchScore: 75,
  dailyMaxQueued: 8,
};

export interface JarvisSettingsRecord {
  id: string;
  activeVoiceProvider: VoiceProvider;
  activeVoiceId: string | null;
  voiceCallAutoSend: boolean;
  modelPreferences: ModelPreferences | null;
  orchestrationMode: OrchestrationMode;
  maxParallelAgents: number;
  ragTopK: number;
  murfMonthlyCharCap: number;
  reserveMurfForLiveCall: boolean;
  pairedEdgeVoiceId: string;
  systemJobStates?: SystemJobStates;
  jobScoutConfig?: JobScoutConfig;
  preferredAddress?: string | null;
  assistantName?: string;
  googleCalendarSyncId?: string | null;
  googleConnectedEmail?: string | null;
  browserlessRegion?: BrowserlessRegion;
  browserSessionMinutes?: number;
  browserMonthlyUnitCap?: number;
  browserKillSwitch?: boolean;
  placesAuthMode?: PlacesAuthMode;
  googleCloudProjectId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface JarvisSettingsRowShape {
  id: string;
  activeVoiceProvider: string;
  activeVoiceId: string | null;
  voiceCallAutoSend: boolean;
  modelPreferences?: unknown;
  orchestrationMode?: string | null;
  maxParallelAgents?: number | null;
  ragTopK?: number | null;
  murfMonthlyCharCap?: number | null;
  reserveMurfForLiveCall?: boolean | null;
  pairedEdgeVoiceId?: string | null;
  systemJobStates?: unknown;
  jobScoutConfig?: unknown;
  preferredAddress?: string | null;
  assistantName?: string | null;
  googleCalendarSyncId?: string | null;
  googleConnectedEmail?: string | null;
  browserlessRegion?: string | null;
  browserSessionMinutes?: number | null;
  browserMonthlyUnitCap?: number | null;
  browserKillSwitch?: boolean | null;
  placesAuthMode?: string | null;
  googleCloudProjectId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface JarvisSettingsStore {
  findUnique(args: {
    where: { id: string };
    select?: Record<string, boolean>;
  }): Promise<JarvisSettingsRowShape | null>;
  upsert(args: {
    where: { id: string };
    update: unknown;
    create: unknown;
  }): Promise<JarvisSettingsRowShape>;
}

export interface OptionalJarvisSettingsPrismaClient {
  jarvisSettings?: JarvisSettingsStore;
}

export const DEFAULT_EDGE_PAIRED_VOICE_ID = "en-US-ChristopherNeural";

export const DEFAULT_JARVIS_SETTINGS: JarvisSettingsRecord = {
  id: "default",
  activeVoiceProvider: "edge",
  activeVoiceId: null,
  voiceCallAutoSend: true,
  modelPreferences: null,
  orchestrationMode: "auto",
  maxParallelAgents: 4,
  ragTopK: 4,
  murfMonthlyCharCap: 100000,
  reserveMurfForLiveCall: false,
  pairedEdgeVoiceId: DEFAULT_EDGE_PAIRED_VOICE_ID,
  systemJobStates: { ...DEFAULT_SYSTEM_JOB_STATES },
  jobScoutConfig: { ...DEFAULT_JOB_SCOUT_CONFIG },
  preferredAddress: null,
  assistantName: DEFAULT_ASSISTANT_NAME,
  googleCalendarSyncId: null,
  googleConnectedEmail: null,
  browserlessRegion: DEFAULT_BROWSERLESS_REGION,
  browserSessionMinutes: DEFAULT_BROWSER_SESSION_MINUTES,
  browserMonthlyUnitCap: DEFAULT_BROWSER_MONTHLY_UNIT_CAP,
  browserKillSwitch: false,
  placesAuthMode: DEFAULT_PLACES_AUTH_MODE,
  googleCloudProjectId: null,
};

function parseSystemJobStates(raw: unknown): SystemJobStates {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_SYSTEM_JOB_STATES };
  }
  const obj = raw as Record<string, unknown>;
  return {
    memoryCompactorPaused: Boolean(obj.memoryCompactorPaused ?? false),
    jobScoutPaused: Boolean(obj.jobScoutPaused ?? false),
    proactiveNudgesPaused: Boolean(obj.proactiveNudgesPaused ?? false),
    selfTrainerPaused: Boolean(obj.selfTrainerPaused ?? false),
  };
}

function parseStringArray(raw: unknown, fallback: string[]): string[] {
  if (!Array.isArray(raw)) return [...fallback];
  const items = raw
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .filter(Boolean);
  return items.length > 0 ? items : [...fallback];
}

function parseJobScoutConfig(raw: unknown): JobScoutConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      targetRoles: [...DEFAULT_JOB_SCOUT_CONFIG.targetRoles],
      locations: [...DEFAULT_JOB_SCOUT_CONFIG.locations],
      minMatchScore: DEFAULT_JOB_SCOUT_CONFIG.minMatchScore,
      dailyMaxQueued: DEFAULT_JOB_SCOUT_CONFIG.dailyMaxQueued,
    };
  }
  const obj = raw as Record<string, unknown>;
  return {
    targetRoles: parseStringArray(
      obj.targetRoles,
      DEFAULT_JOB_SCOUT_CONFIG.targetRoles,
    ),
    locations: parseStringArray(
      obj.locations,
      DEFAULT_JOB_SCOUT_CONFIG.locations,
    ),
    minMatchScore: clampInt(
      typeof obj.minMatchScore === "number" ? obj.minMatchScore : undefined,
      10,
      100,
      DEFAULT_JOB_SCOUT_CONFIG.minMatchScore,
    ),
    dailyMaxQueued: clampInt(
      typeof obj.dailyMaxQueued === "number" ? obj.dailyMaxQueued : undefined,
      1,
      25,
      DEFAULT_JOB_SCOUT_CONFIG.dailyMaxQueued,
    ),
  };
}

function normalizeVoiceProvider(raw: string | null | undefined): VoiceProvider {
  return raw === "murf" ? "murf" : "edge";
}

function normalizeOrchestrationMode(
  raw: string | null | undefined,
): OrchestrationMode {
  return raw === "manual" ? "manual" : "auto";
}

function clampInt(
  value: number | null | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function parseModelPreferences(raw: unknown): ModelPreferences | null {
  if (raw == null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw as ModelPreferences;
}

function normalizeOptionalString(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function parseJarvisSettingsRecord(
  raw: unknown,
): JarvisSettingsRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Partial<JarvisSettingsRowShape>;
  if (typeof row.id !== "string") return null;

  return {
    id: row.id,
    activeVoiceProvider: normalizeVoiceProvider(row.activeVoiceProvider),
    activeVoiceId:
      typeof row.activeVoiceId === "string" ? row.activeVoiceId : null,
    voiceCallAutoSend:
      typeof row.voiceCallAutoSend === "boolean" ? row.voiceCallAutoSend : true,
    modelPreferences: parseModelPreferences(row.modelPreferences),
    orchestrationMode: normalizeOrchestrationMode(row.orchestrationMode),
    maxParallelAgents: clampInt(row.maxParallelAgents, 1, 4, 4),
    ragTopK: clampInt(row.ragTopK, 1, 10, 4),
    murfMonthlyCharCap: clampInt(
      row.murfMonthlyCharCap,
      1000,
      10_000_000,
      100000,
    ),
    reserveMurfForLiveCall: Boolean(row.reserveMurfForLiveCall ?? false),
    pairedEdgeVoiceId:
      typeof row.pairedEdgeVoiceId === "string" && row.pairedEdgeVoiceId.trim()
        ? row.pairedEdgeVoiceId.trim()
        : DEFAULT_EDGE_PAIRED_VOICE_ID,
    systemJobStates: parseSystemJobStates(row.systemJobStates),
    jobScoutConfig: parseJobScoutConfig(row.jobScoutConfig),
    preferredAddress: normalizeOptionalString(row.preferredAddress),
    assistantName: resolveAssistantName(row.assistantName),
    googleCalendarSyncId: normalizeOptionalString(row.googleCalendarSyncId),
    googleConnectedEmail: normalizeOptionalString(row.googleConnectedEmail),
    browserlessRegion: normalizeBrowserlessRegion(row.browserlessRegion),
    browserSessionMinutes: clampInt(
      row.browserSessionMinutes,
      2,
      60,
      DEFAULT_BROWSER_SESSION_MINUTES,
    ),
    browserMonthlyUnitCap: clampInt(
      row.browserMonthlyUnitCap,
      100,
      1_000_000,
      DEFAULT_BROWSER_MONTHLY_UNIT_CAP,
    ),
    browserKillSwitch: Boolean(row.browserKillSwitch ?? false),
    placesAuthMode: normalizePlacesAuthMode(row.placesAuthMode),
    googleCloudProjectId: normalizeOptionalString(row.googleCloudProjectId),
  };
}

function mapRowToRecord(row: JarvisSettingsRowShape): JarvisSettingsRecord {
  return {
    id: row.id,
    activeVoiceProvider: normalizeVoiceProvider(row.activeVoiceProvider),
    activeVoiceId: row.activeVoiceId ?? null,
    voiceCallAutoSend: row.voiceCallAutoSend,
    modelPreferences: parseModelPreferences(row.modelPreferences),
    orchestrationMode: normalizeOrchestrationMode(row.orchestrationMode),
    maxParallelAgents: clampInt(row.maxParallelAgents, 1, 4, 4),
    ragTopK: clampInt(row.ragTopK, 1, 10, 4),
    murfMonthlyCharCap: clampInt(
      row.murfMonthlyCharCap,
      1000,
      10_000_000,
      100000,
    ),
    reserveMurfForLiveCall: Boolean(row.reserveMurfForLiveCall ?? false),
    pairedEdgeVoiceId:
      row.pairedEdgeVoiceId?.trim() || DEFAULT_EDGE_PAIRED_VOICE_ID,
    systemJobStates: parseSystemJobStates(row.systemJobStates),
    jobScoutConfig: parseJobScoutConfig(row.jobScoutConfig),
    preferredAddress: normalizeOptionalString(row.preferredAddress),
    assistantName: resolveAssistantName(row.assistantName),
    googleCalendarSyncId: normalizeOptionalString(row.googleCalendarSyncId),
    googleConnectedEmail: normalizeOptionalString(row.googleConnectedEmail),
    browserlessRegion: normalizeBrowserlessRegion(row.browserlessRegion),
    browserSessionMinutes: clampInt(
      row.browserSessionMinutes,
      2,
      60,
      DEFAULT_BROWSER_SESSION_MINUTES,
    ),
    browserMonthlyUnitCap: clampInt(
      row.browserMonthlyUnitCap,
      100,
      1_000_000,
      DEFAULT_BROWSER_MONTHLY_UNIT_CAP,
    ),
    browserKillSwitch: Boolean(row.browserKillSwitch ?? false),
    placesAuthMode: normalizePlacesAuthMode(row.placesAuthMode),
    googleCloudProjectId: normalizeOptionalString(row.googleCloudProjectId),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function loadSettingsRow(
  prisma: OptionalJarvisSettingsPrismaClient,
): Promise<JarvisSettingsRowShape | null> {
  if (!prisma.jarvisSettings) return null;
  if (legacySettingsColumnsOnly) {
    return prisma.jarvisSettings.findUnique({
      where: { id: "default" },
      select: { ...LEGACY_JARVIS_SETTINGS_SELECT },
    });
  }
  try {
    return await prisma.jarvisSettings.findUnique({
      where: { id: "default" },
    });
  } catch (err) {
    if (!isPrismaMissingSchemaError(err)) throw err;
    legacySettingsColumnsOnly = true;
    return prisma.jarvisSettings.findUnique({
      where: { id: "default" },
      select: { ...LEGACY_JARVIS_SETTINGS_SELECT },
    });
  }
}

/**
 * Loads the singleton JarvisSettings record, returning safe defaults when unset or on minimal test mocks.
 */
export async function getJarvisSettings(
  client?: OptionalJarvisSettingsPrismaClient,
): Promise<JarvisSettingsRecord> {
  if (client === undefined && cachedDefaultSettings) {
    if (Date.now() < cachedDefaultSettings.expiresAt) {
      return cachedDefaultSettings.value;
    }
    cachedDefaultSettings = null;
  }

  try {
    const prisma =
      client === undefined
        ? (getPrisma() as unknown as OptionalJarvisSettingsPrismaClient)
        : client;

    if (!prisma.jarvisSettings) {
      return { ...DEFAULT_JARVIS_SETTINGS };
    }

    const row = await loadSettingsRow(prisma);
    const resolved = row ? mapRowToRecord(row) : { ...DEFAULT_JARVIS_SETTINGS };
    if (client === undefined) {
      cachedDefaultSettings = {
        value: resolved,
        expiresAt: Date.now() + SETTINGS_CACHE_TTL_MS,
      };
    }
    return resolved;
  } catch {
    return { ...DEFAULT_JARVIS_SETTINGS };
  }
}

function buildPreservedDefaults(existing: JarvisSettingsRowShape | null) {
  return {
    activeVoiceProvider: normalizeVoiceProvider(
      existing?.activeVoiceProvider ?? "edge",
    ),
    activeVoiceId: existing?.activeVoiceId ?? null,
    voiceCallAutoSend: existing?.voiceCallAutoSend ?? true,
    modelPreferences:
      existing?.modelPreferences !== undefined
        ? existing.modelPreferences
        : null,
    orchestrationMode: normalizeOrchestrationMode(existing?.orchestrationMode),
    maxParallelAgents: clampInt(existing?.maxParallelAgents, 1, 4, 4),
    ragTopK: clampInt(existing?.ragTopK, 1, 10, 4),
    murfMonthlyCharCap: clampInt(
      existing?.murfMonthlyCharCap,
      1000,
      10_000_000,
      100000,
    ),
    reserveMurfForLiveCall: Boolean(existing?.reserveMurfForLiveCall ?? false),
    pairedEdgeVoiceId:
      existing?.pairedEdgeVoiceId?.trim() || DEFAULT_EDGE_PAIRED_VOICE_ID,
    systemJobStates: parseSystemJobStates(existing?.systemJobStates),
    jobScoutConfig: parseJobScoutConfig(existing?.jobScoutConfig),
    preferredAddress: normalizeOptionalString(existing?.preferredAddress),
    assistantName: resolveAssistantName(existing?.assistantName),
    googleCalendarSyncId: normalizeOptionalString(
      existing?.googleCalendarSyncId,
    ),
    googleConnectedEmail: normalizeOptionalString(
      existing?.googleConnectedEmail,
    ),
    browserlessRegion: normalizeBrowserlessRegion(existing?.browserlessRegion),
    browserSessionMinutes: clampInt(
      existing?.browserSessionMinutes,
      2,
      60,
      DEFAULT_BROWSER_SESSION_MINUTES,
    ),
    browserMonthlyUnitCap: clampInt(
      existing?.browserMonthlyUnitCap,
      100,
      1_000_000,
      DEFAULT_BROWSER_MONTHLY_UNIT_CAP,
    ),
    browserKillSwitch: Boolean(existing?.browserKillSwitch ?? false),
    placesAuthMode: normalizePlacesAuthMode(existing?.placesAuthMode),
    googleCloudProjectId: normalizeOptionalString(
      existing?.googleCloudProjectId,
    ),
  };
}

/**
 * Updates voice and Murf quota/twin fields on the singleton JarvisSettings row.
 */
export async function updateJarvisSettings(
  input: {
    activeVoiceProvider: VoiceProvider;
    activeVoiceId?: string | null;
    voiceCallAutoSend?: boolean;
    murfMonthlyCharCap?: number;
    reserveMurfForLiveCall?: boolean;
    pairedEdgeVoiceId?: string;
  },
  client?: OptionalJarvisSettingsPrismaClient,
): Promise<JarvisSettingsRecord> {
  const prisma =
    client === undefined
      ? (getPrisma() as unknown as OptionalJarvisSettingsPrismaClient)
      : client;

  if (!prisma.jarvisSettings) {
    throw new Error("JarvisSettings storage is unavailable.");
  }

  const cleanVoiceId =
    input.activeVoiceId !== undefined
      ? input.activeVoiceId?.trim() || null
      : undefined;

  const existing = await prisma.jarvisSettings.findUnique({
    where: { id: "default" },
  });
  const base = buildPreservedDefaults(existing);

  const payload = {
    ...base,
    activeVoiceProvider: normalizeVoiceProvider(input.activeVoiceProvider),
    activeVoiceId:
      cleanVoiceId !== undefined ? cleanVoiceId : base.activeVoiceId,
    voiceCallAutoSend:
      input.voiceCallAutoSend !== undefined
        ? input.voiceCallAutoSend
        : base.voiceCallAutoSend,
    murfMonthlyCharCap:
      input.murfMonthlyCharCap !== undefined
        ? clampInt(input.murfMonthlyCharCap, 1000, 10_000_000, 100000)
        : base.murfMonthlyCharCap,
    reserveMurfForLiveCall:
      input.reserveMurfForLiveCall !== undefined
        ? input.reserveMurfForLiveCall
        : base.reserveMurfForLiveCall,
    pairedEdgeVoiceId:
      input.pairedEdgeVoiceId !== undefined
        ? input.pairedEdgeVoiceId.trim() || DEFAULT_EDGE_PAIRED_VOICE_ID
        : base.pairedEdgeVoiceId,
  };

  const saved = await prisma.jarvisSettings.upsert({
    where: { id: "default" },
    update: {
      ...payload,
      updatedAt: new Date(),
    },
    create: {
      id: "default",
      ...payload,
    },
  });

  if (!client) {
    cachedDefaultSettings = null;
    await import("./hot-cache")
      .then((m) => m.invalidateSettingsHotCache())
      .catch(() => {});
  }

  return mapRowToRecord(saved);
}

/**
 * Updates LLM model preferences without touching voice or orchestration fields.
 */
export async function updateJarvisModelPreferences(
  modelPreferences: ModelPreferences,
  client?: OptionalJarvisSettingsPrismaClient,
): Promise<JarvisSettingsRecord> {
  const prisma =
    client === undefined
      ? (getPrisma() as unknown as OptionalJarvisSettingsPrismaClient)
      : client;

  if (!prisma.jarvisSettings) {
    throw new Error("JarvisSettings storage is unavailable.");
  }

  const existing = await prisma.jarvisSettings.findUnique({
    where: { id: "default" },
  });
  const base = buildPreservedDefaults(existing);

  const saved = await prisma.jarvisSettings.upsert({
    where: { id: "default" },
    update: {
      ...base,
      modelPreferences,
      updatedAt: new Date(),
    },
    create: {
      id: "default",
      ...base,
      modelPreferences,
    },
  });

  if (!client) {
    cachedDefaultSettings = null;
    await import("./hot-cache")
      .then((m) => m.invalidateSettingsHotCache())
      .catch(() => {});
  }

  return mapRowToRecord(saved);
}

/**
 * Updates JARVIS v4 orchestration controls (auto vs manual mode, max parallel agents, RAG top-K).
 */
export async function updateJarvisOrchestrationSettings(
  input: {
    orchestrationMode: OrchestrationMode;
    maxParallelAgents?: number;
    ragTopK?: number;
  },
  client?: OptionalJarvisSettingsPrismaClient,
): Promise<JarvisSettingsRecord> {
  const prisma =
    client === undefined
      ? (getPrisma() as unknown as OptionalJarvisSettingsPrismaClient)
      : client;

  if (!prisma.jarvisSettings) {
    throw new Error("JarvisSettings storage is unavailable.");
  }

  const existing = await prisma.jarvisSettings.findUnique({
    where: { id: "default" },
  });
  const base = buildPreservedDefaults(existing);

  const payload = {
    ...base,
    orchestrationMode: normalizeOrchestrationMode(input.orchestrationMode),
    maxParallelAgents:
      input.maxParallelAgents !== undefined
        ? clampInt(input.maxParallelAgents, 1, 4, 4)
        : base.maxParallelAgents,
    ragTopK:
      input.ragTopK !== undefined
        ? clampInt(input.ragTopK, 1, 10, 4)
        : base.ragTopK,
  };

  const saved = await prisma.jarvisSettings.upsert({
    where: { id: "default" },
    update: {
      ...payload,
      updatedAt: new Date(),
    },
    create: {
      id: "default",
      ...payload,
    },
  });

  if (!client) {
    cachedDefaultSettings = null;
    await import("./hot-cache")
      .then((m) => m.invalidateSettingsHotCache())
      .catch(() => {});
  }

  return mapRowToRecord(saved);
}

/**
 * Updates pause flags for system automation jobs on JarvisSettings.
 */
export async function updateSystemJobStates(
  patch: Partial<SystemJobStates>,
  client?: OptionalJarvisSettingsPrismaClient,
): Promise<JarvisSettingsRecord> {
  const prisma =
    client === undefined
      ? (getPrisma() as unknown as OptionalJarvisSettingsPrismaClient)
      : client;

  if (!prisma.jarvisSettings) {
    throw new Error("JarvisSettings storage is unavailable.");
  }

  const existing = await prisma.jarvisSettings.findUnique({
    where: { id: "default" },
  });
  const base = buildPreservedDefaults(existing);
  const nextStates: SystemJobStates = {
    ...base.systemJobStates,
    ...patch,
  };

  const saved = await prisma.jarvisSettings.upsert({
    where: { id: "default" },
    update: {
      ...base,
      systemJobStates: nextStates,
      updatedAt: new Date(),
    },
    create: {
      id: "default",
      ...base,
      systemJobStates: nextStates,
    },
  });

  if (!client) {
    cachedDefaultSettings = null;
    await import("./hot-cache")
      .then((m) => m.invalidateSettingsHotCache())
      .catch(() => {});
  }

  return mapRowToRecord(saved);
}

/**
 * Updates Job Scout configuration on JarvisSettings.
 */
export async function updateJobScoutConfig(
  patch: Partial<JobScoutConfig>,
  client?: OptionalJarvisSettingsPrismaClient,
): Promise<JarvisSettingsRecord> {
  const prisma =
    client === undefined
      ? (getPrisma() as unknown as OptionalJarvisSettingsPrismaClient)
      : client;

  if (!prisma.jarvisSettings) {
    throw new Error("JarvisSettings storage is unavailable.");
  }

  const existing = await prisma.jarvisSettings.findUnique({
    where: { id: "default" },
  });
  const base = buildPreservedDefaults(existing);
  const nextConfig = parseJobScoutConfig({
    ...base.jobScoutConfig,
    ...patch,
  });

  const saved = await prisma.jarvisSettings.upsert({
    where: { id: "default" },
    update: {
      ...base,
      jobScoutConfig: nextConfig,
      updatedAt: new Date(),
    },
    create: {
      id: "default",
      ...base,
      jobScoutConfig: nextConfig,
    },
  });

  if (!client) {
    cachedDefaultSettings = null;
    await import("./hot-cache")
      .then((m) => m.invalidateSettingsHotCache())
      .catch(() => {});
  }

  return mapRowToRecord(saved);
}

/**
 * Updates preferred user salutation (e.g., "Boss", "Sir", or null for default) on JarvisSettings.
 */
export async function updatePreferredAddress(
  preferredAddress: string | null,
  client?: OptionalJarvisSettingsPrismaClient,
): Promise<JarvisSettingsRecord> {
  const prisma =
    client === undefined
      ? (getPrisma() as unknown as OptionalJarvisSettingsPrismaClient)
      : client;

  if (!prisma.jarvisSettings) {
    throw new Error("JarvisSettings storage is unavailable.");
  }

  const existing = await prisma.jarvisSettings.findUnique({
    where: { id: "default" },
  });
  const base = buildPreservedDefaults(existing);
  const normalized = normalizeOptionalString(preferredAddress);

  const saved = await prisma.jarvisSettings.upsert({
    where: { id: "default" },
    update: {
      ...base,
      preferredAddress: normalized,
      updatedAt: new Date(),
    },
    create: {
      id: "default",
      ...base,
      preferredAddress: normalized,
    },
  });

  if (!client) {
    cachedDefaultSettings = null;
    await import("./hot-cache")
      .then((m) => m.invalidateSettingsHotCache())
      .catch(() => {});
  }

  return mapRowToRecord(saved);
}

/**
 * Updates the custom AI assistant display name (`assistantName`) on JarvisSettings
 * and immediately invalidates the hot settings cache (`jarvis:hot:settings:v1`).
 */
export async function updateAssistantName(
  assistantName: string,
  client?: OptionalJarvisSettingsPrismaClient,
): Promise<JarvisSettingsRecord> {
  const validated = validateAssistantNameInput(assistantName);
  if (!validated.ok) {
    throw new Error(validated.error);
  }

  const prisma =
    client === undefined
      ? (getPrisma() as unknown as OptionalJarvisSettingsPrismaClient)
      : client;

  if (!prisma.jarvisSettings) {
    throw new Error("JarvisSettings storage is unavailable.");
  }

  const existing = await prisma.jarvisSettings.findUnique({
    where: { id: "default" },
  });
  const base = buildPreservedDefaults(existing);

  const saved = await prisma.jarvisSettings.upsert({
    where: { id: "default" },
    update: {
      ...base,
      assistantName: validated.value,
      updatedAt: new Date(),
    },
    create: {
      id: "default",
      ...base,
      assistantName: validated.value,
    },
  });

  if (!client) {
    cachedDefaultSettings = null;
    await Promise.all([
      import("./hot-cache")
        .then((m) => m.invalidateSettingsHotCache())
        .catch(() => {}),
      import("./state-snapshot-service")
        .then((m) => m.invalidateAuthoritativeState())
        .catch(() => {}),
    ]);
  }

  return mapRowToRecord(saved);
}

/**
 * Updates Google Workspace connection email and optional "JARVIS OS" secondary Calendar sync ID.
 */
export async function updateGoogleWorkspaceSettings(
  patch: {
    googleConnectedEmail?: string | null;
    googleCalendarSyncId?: string | null;
  },
  client?: OptionalJarvisSettingsPrismaClient,
): Promise<JarvisSettingsRecord> {
  const prisma =
    client === undefined
      ? (getPrisma() as unknown as OptionalJarvisSettingsPrismaClient)
      : client;

  if (!prisma.jarvisSettings) {
    throw new Error("JarvisSettings storage is unavailable.");
  }

  const existing = await prisma.jarvisSettings.findUnique({
    where: { id: "default" },
  });
  const base = buildPreservedDefaults(existing);
  const nextEmail =
    patch.googleConnectedEmail !== undefined
      ? normalizeOptionalString(patch.googleConnectedEmail)
      : base.googleConnectedEmail;
  const nextCalendarSyncId =
    patch.googleCalendarSyncId !== undefined
      ? normalizeOptionalString(patch.googleCalendarSyncId)
      : base.googleCalendarSyncId;

  const saved = await prisma.jarvisSettings.upsert({
    where: { id: "default" },
    update: {
      ...base,
      googleConnectedEmail: nextEmail,
      googleCalendarSyncId: nextCalendarSyncId,
      updatedAt: new Date(),
    },
    create: {
      id: "default",
      ...base,
      googleConnectedEmail: nextEmail,
      googleCalendarSyncId: nextCalendarSyncId,
    },
  });

  if (!client) {
    cachedDefaultSettings = null;
    await import("./hot-cache")
      .then((m) => m.invalidateSettingsHotCache())
      .catch(() => {});
  }

  return mapRowToRecord(saved);
}

/**
 * Updates browser runtime limits and Places auth mode without wiping voice columns.
 */
export async function updateBrowserRuntimeSettings(
  patch: {
    browserlessRegion?: string | null;
    browserSessionMinutes?: number | null;
    browserMonthlyUnitCap?: number | null;
    browserKillSwitch?: boolean | null;
    placesAuthMode?: string | null;
    googleCloudProjectId?: string | null;
  },
  client?: OptionalJarvisSettingsPrismaClient,
): Promise<JarvisSettingsRecord> {
  const prisma =
    client === undefined
      ? (getPrisma() as unknown as OptionalJarvisSettingsPrismaClient)
      : client;
  if (!prisma.jarvisSettings) {
    throw new Error("JarvisSettings storage is unavailable.");
  }
  const existing = await prisma.jarvisSettings.findUnique({
    where: { id: "default" },
  });
  const base = buildPreservedDefaults(existing);
  const next = {
    ...base,
    browserlessRegion:
      patch.browserlessRegion !== undefined
        ? normalizeBrowserlessRegion(patch.browserlessRegion)
        : base.browserlessRegion,
    browserSessionMinutes:
      patch.browserSessionMinutes !== undefined
        ? clampInt(
            patch.browserSessionMinutes,
            2,
            60,
            DEFAULT_BROWSER_SESSION_MINUTES,
          )
        : base.browserSessionMinutes,
    browserMonthlyUnitCap:
      patch.browserMonthlyUnitCap !== undefined
        ? clampInt(
            patch.browserMonthlyUnitCap,
            100,
            1_000_000,
            DEFAULT_BROWSER_MONTHLY_UNIT_CAP,
          )
        : base.browserMonthlyUnitCap,
    browserKillSwitch:
      patch.browserKillSwitch !== undefined
        ? Boolean(patch.browserKillSwitch)
        : base.browserKillSwitch,
    placesAuthMode:
      patch.placesAuthMode !== undefined
        ? normalizePlacesAuthMode(patch.placesAuthMode)
        : base.placesAuthMode,
    googleCloudProjectId:
      patch.googleCloudProjectId !== undefined
        ? normalizeOptionalString(patch.googleCloudProjectId)
        : base.googleCloudProjectId,
  };
  const saved = await prisma.jarvisSettings.upsert({
    where: { id: "default" },
    update: { ...next, updatedAt: new Date() },
    create: { id: "default", ...next },
  });
  if (!client) {
    cachedDefaultSettings = null;
    await import("./hot-cache")
      .then((m) => m.invalidateSettingsHotCache())
      .catch(() => {});
  }
  return mapRowToRecord(saved);
}
