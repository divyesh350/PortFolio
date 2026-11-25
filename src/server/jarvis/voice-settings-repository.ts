/**
 * @file voice-settings-repository.ts
 * @description Single-row persistence layer for JarvisSettings (voice preferences,
 *              live-call auto-send, and per-provider LLM model overrides).
 */

import { getPrisma } from "@/server/db/prisma";
import type { ModelPreferences } from "./router-config";

export type VoiceProvider = "murf" | "edge";

export interface JarvisSettingsRecord {
  id: string;
  activeVoiceProvider: VoiceProvider;
  activeVoiceId: string | null;
  voiceCallAutoSend: boolean;
  modelPreferences: ModelPreferences | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface JarvisSettingsStore {
  findUnique(args: { where: { id: string } }): Promise<{
    id: string;
    activeVoiceProvider: string;
    activeVoiceId: string | null;
    voiceCallAutoSend: boolean;
    modelPreferences?: unknown;
    createdAt?: Date;
    updatedAt?: Date;
  } | null>;
  upsert(args: {
    where: { id: string };
    update: unknown;
    create: unknown;
  }): Promise<{
    id: string;
    activeVoiceProvider: string;
    activeVoiceId: string | null;
    voiceCallAutoSend: boolean;
    modelPreferences?: unknown;
    createdAt?: Date;
    updatedAt?: Date;
  }>;
}

export interface OptionalJarvisSettingsPrismaClient {
  jarvisSettings?: JarvisSettingsStore;
}

export const DEFAULT_JARVIS_SETTINGS: JarvisSettingsRecord = {
  id: "default",
  activeVoiceProvider: "edge",
  activeVoiceId: null,
  voiceCallAutoSend: true,
  modelPreferences: null,
};

function normalizeVoiceProvider(raw: string | null | undefined): VoiceProvider {
  return raw === "murf" ? "murf" : "edge";
}

function parseModelPreferences(raw: unknown): ModelPreferences | null {
  if (raw == null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw as ModelPreferences;
}

function mapRowToRecord(row: {
  id: string;
  activeVoiceProvider: string;
  activeVoiceId: string | null;
  voiceCallAutoSend: boolean;
  modelPreferences?: unknown;
  createdAt?: Date;
  updatedAt?: Date;
}): JarvisSettingsRecord {
  return {
    id: row.id,
    activeVoiceProvider: normalizeVoiceProvider(row.activeVoiceProvider),
    activeVoiceId: row.activeVoiceId ?? null,
    voiceCallAutoSend: row.voiceCallAutoSend,
    modelPreferences: parseModelPreferences(row.modelPreferences),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Loads the singleton JarvisSettings record, returning safe defaults when unset or on minimal test mocks.
 */
export async function getJarvisSettings(
  client?: OptionalJarvisSettingsPrismaClient,
): Promise<JarvisSettingsRecord> {
  const prisma =
    client === undefined
      ? (getPrisma() as unknown as OptionalJarvisSettingsPrismaClient)
      : client;

  if (!prisma.jarvisSettings) {
    return { ...DEFAULT_JARVIS_SETTINGS };
  }

  try {
    const row = await prisma.jarvisSettings.findUnique({
      where: { id: "default" },
    });
    if (!row) {
      return { ...DEFAULT_JARVIS_SETTINGS };
    }
    return mapRowToRecord(row);
  } catch {
    return { ...DEFAULT_JARVIS_SETTINGS };
  }
}

/**
 * Updates voice fields on the singleton JarvisSettings row (preserves modelPreferences when omitted).
 */
export async function updateJarvisSettings(
  input: {
    activeVoiceProvider: VoiceProvider;
    activeVoiceId?: string | null;
    voiceCallAutoSend?: boolean;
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

  const nextProvider = normalizeVoiceProvider(input.activeVoiceProvider);
  const nextVoiceId =
    cleanVoiceId !== undefined
      ? cleanVoiceId
      : (existing?.activeVoiceId ?? null);
  const nextAutoSend =
    input.voiceCallAutoSend !== undefined
      ? input.voiceCallAutoSend
      : (existing?.voiceCallAutoSend ?? true);
  const nextModelPrefs =
    existing?.modelPreferences !== undefined ? existing.modelPreferences : null;

  const saved = await prisma.jarvisSettings.upsert({
    where: { id: "default" },
    update: {
      activeVoiceProvider: nextProvider,
      activeVoiceId: nextVoiceId,
      voiceCallAutoSend: nextAutoSend,
      modelPreferences: nextModelPrefs,
      updatedAt: new Date(),
    },
    create: {
      id: "default",
      activeVoiceProvider: nextProvider,
      activeVoiceId: nextVoiceId,
      voiceCallAutoSend: nextAutoSend,
      modelPreferences: null,
    },
  });

  return mapRowToRecord(saved);
}

/**
 * Updates LLM model preferences without touching voice fields.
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

  const nextProvider = normalizeVoiceProvider(
    existing?.activeVoiceProvider ?? "edge",
  );
  const nextVoiceId = existing?.activeVoiceId ?? null;
  const nextAutoSend = existing?.voiceCallAutoSend ?? true;

  const saved = await prisma.jarvisSettings.upsert({
    where: { id: "default" },
    update: {
      activeVoiceProvider: nextProvider,
      activeVoiceId: nextVoiceId,
      voiceCallAutoSend: nextAutoSend,
      modelPreferences,
      updatedAt: new Date(),
    },
    create: {
      id: "default",
      activeVoiceProvider: nextProvider,
      activeVoiceId: nextVoiceId,
      voiceCallAutoSend: nextAutoSend,
      modelPreferences,
    },
  });

  return mapRowToRecord(saved);
}
