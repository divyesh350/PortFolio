/**
 * @file voice-settings-repository.ts
 * @description Single-row persistence layer for JarvisSettings (active voice provider,
 *              selected ElevenLabs voice ID, and live-call auto-send preference).
 *
 * @responsibilities
 * - Retrieve the singleton JarvisSettings row (id: "default") with safe defaults when absent.
 * - Upsert activeVoiceProvider ("elevenlabs" | "edge"), elevenLabsVoiceId, and voiceCallAutoSend.
 * - Support injectable Prisma client for database-free unit tests.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Prisma client accessor
 *
 * @usedBy
 * - src/server/jarvis/voice-service.ts
 * - src/server/actions/settings.actions.ts
 * - src/app/api/jarvis/voices/route.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { getPrisma } from "@/server/db/prisma";

export type VoiceProvider = "elevenlabs" | "edge";

export interface JarvisSettingsRecord {
  id: string;
  activeVoiceProvider: VoiceProvider;
  elevenLabsVoiceId: string | null;
  voiceCallAutoSend: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface JarvisSettingsStore {
  findUnique(args: { where: { id: string } }): Promise<{
    id: string;
    activeVoiceProvider: string;
    elevenLabsVoiceId: string | null;
    voiceCallAutoSend: boolean;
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
    elevenLabsVoiceId: string | null;
    voiceCallAutoSend: boolean;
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
  elevenLabsVoiceId: null,
  voiceCallAutoSend: true,
};

function normalizeVoiceProvider(raw: string | null | undefined): VoiceProvider {
  return raw === "elevenlabs" ? "elevenlabs" : "edge";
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
    return {
      id: row.id,
      activeVoiceProvider: normalizeVoiceProvider(row.activeVoiceProvider),
      elevenLabsVoiceId: row.elevenLabsVoiceId ?? null,
      voiceCallAutoSend: row.voiceCallAutoSend,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  } catch {
    return { ...DEFAULT_JARVIS_SETTINGS };
  }
}

/**
 * Updates the singleton JarvisSettings row.
 */
export async function updateJarvisSettings(
  input: {
    activeVoiceProvider: VoiceProvider;
    elevenLabsVoiceId?: string | null;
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
    input.elevenLabsVoiceId !== undefined
      ? input.elevenLabsVoiceId?.trim() || null
      : undefined;

  const existing = await prisma.jarvisSettings.findUnique({
    where: { id: "default" },
  });

  const nextProvider = normalizeVoiceProvider(input.activeVoiceProvider);
  const nextVoiceId =
    cleanVoiceId !== undefined
      ? cleanVoiceId
      : (existing?.elevenLabsVoiceId ?? null);
  const nextAutoSend =
    input.voiceCallAutoSend !== undefined
      ? input.voiceCallAutoSend
      : (existing?.voiceCallAutoSend ?? true);

  const saved = await prisma.jarvisSettings.upsert({
    where: { id: "default" },
    update: {
      activeVoiceProvider: nextProvider,
      elevenLabsVoiceId: nextVoiceId,
      voiceCallAutoSend: nextAutoSend,
      updatedAt: new Date(),
    },
    create: {
      id: "default",
      activeVoiceProvider: nextProvider,
      elevenLabsVoiceId: nextVoiceId,
      voiceCallAutoSend: nextAutoSend,
    },
  });

  return {
    id: saved.id,
    activeVoiceProvider: normalizeVoiceProvider(saved.activeVoiceProvider),
    elevenLabsVoiceId: saved.elevenLabsVoiceId ?? null,
    voiceCallAutoSend: saved.voiceCallAutoSend,
    createdAt: saved.createdAt,
    updatedAt: saved.updatedAt,
  };
}
