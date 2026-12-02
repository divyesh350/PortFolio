/**
 * @file voice-twins.ts
 * @description Zero-dependency Murf Falcon 2.1 <-> Edge-TTS voice twin catalog,
 *              gender/locale validation, and monthly quota math.
 *              Safe to import from both server routers and `"use client"` Preferences UI components.
 *
 * @responsibilities
 * - Define `VOICE_TWIN_CATALOG` (gender & locale paired Murf -> Edge mappings) and `MURF_EDGE_TWIN_MAP`.
 * - Resolve and validate gender/locale-matched Edge-TTS twins so Murf failover never swaps voice gender.
 * - Compute monthly character quota ratio and warning tier (`ok` | `amber` | `critical`).
 *
 * @dependencies
 * - None (pure constants & arithmetic)
 *
 * @usedBy
 * - src/server/jarvis/voice/tts-router.ts
 * - src/components/admin/settings/preferences-dashboard.tsx
 * - scripts/backfill-v9-phase0.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

export type MurfWarningLevel = "ok" | "amber" | "critical";
export type VoiceGender = "female" | "male";

export const DEFAULT_EDGE_FALLBACK_VOICE_ID = "en-US-ChristopherNeural";
export const MURF_AMBER_THRESHOLD = 0.8;
export const MURF_HARD_SWITCH_THRESHOLD = 0.95;

export interface VoiceTwinDefinition {
  murfVoiceId: string;
  edgeVoiceId: string;
  gender: VoiceGender;
  locale: string;
}

export interface EdgeTwinVoiceOption {
  id: string;
  name: string;
  gender: VoiceGender;
  locale: string;
  pairedWith?: string;
}

export const CURATED_EDGE_TWIN_VOICES: EdgeTwinVoiceOption[] = [
  {
    id: "en-US-ChristopherNeural",
    name: "Christopher (US Baritone — Terrell twin)",
    gender: "male",
    locale: "en-US",
    pairedWith: "Terrell",
  },
  {
    id: "en-GB-RyanNeural",
    name: "Ryan (UK Executive — Gordon twin)",
    gender: "male",
    locale: "en-GB",
    pairedWith: "Gordon",
  },
  {
    id: "en-IN-PrabhatNeural",
    name: "Prabhat (IN Steady — Matthew twin)",
    gender: "male",
    locale: "en-IN",
    pairedWith: "Matthew",
  },
  {
    id: "en-US-AriaNeural",
    name: "Aria (US Crisp — Natalie twin)",
    gender: "female",
    locale: "en-US",
    pairedWith: "Natalie",
  },
  {
    id: "en-IN-NeerjaNeural",
    name: "Neerja (IN Warm — Isha twin)",
    gender: "female",
    locale: "en-IN",
    pairedWith: "Isha",
  },
  {
    id: "en-GB-LibbyNeural",
    name: "Libby (UK Crisp — Female)",
    gender: "female",
    locale: "en-GB",
  },
  {
    id: "en-IN-AaravNeural",
    name: "Aarav (IN Neural — Male)",
    gender: "male",
    locale: "en-IN",
  },
];

export const VOICE_TWIN_CATALOG: VoiceTwinDefinition[] = [
  {
    murfVoiceId: "Terrell",
    edgeVoiceId: "en-US-ChristopherNeural",
    gender: "male",
    locale: "en-US",
  },
  {
    murfVoiceId: "Gordon",
    edgeVoiceId: "en-GB-RyanNeural",
    gender: "male",
    locale: "en-GB",
  },
  {
    murfVoiceId: "Matthew",
    edgeVoiceId: "en-IN-PrabhatNeural",
    gender: "male",
    locale: "en-IN",
  },
  {
    murfVoiceId: "Natalie",
    edgeVoiceId: "en-US-AriaNeural",
    gender: "female",
    locale: "en-US",
  },
  {
    murfVoiceId: "Isha",
    edgeVoiceId: "en-IN-NeerjaNeural",
    gender: "female",
    locale: "en-IN",
  },
  {
    murfVoiceId: "Ananya",
    edgeVoiceId: "en-IN-NeerjaNeural",
    gender: "female",
    locale: "en-IN",
  },
  {
    murfVoiceId: "Aarav",
    edgeVoiceId: "en-IN-PrabhatNeural",
    gender: "male",
    locale: "en-IN",
  },
  {
    murfVoiceId: "Amara",
    edgeVoiceId: "en-US-AriaNeural",
    gender: "female",
    locale: "en-US",
  },
  {
    murfVoiceId: "Alicia",
    edgeVoiceId: "en-US-AriaNeural",
    gender: "female",
    locale: "en-US",
  },
  {
    murfVoiceId: "Julia",
    edgeVoiceId: "en-GB-LibbyNeural",
    gender: "female",
    locale: "en-GB",
  },
  {
    murfVoiceId: "Ken",
    edgeVoiceId: "en-US-ChristopherNeural",
    gender: "male",
    locale: "en-US",
  },
  {
    murfVoiceId: "Miles",
    edgeVoiceId: "en-US-ChristopherNeural",
    gender: "male",
    locale: "en-US",
  },
];

export const MURF_EDGE_TWIN_MAP: Record<string, string> = Object.fromEntries(
  VOICE_TWIN_CATALOG.map((entry) => [entry.murfVoiceId, entry.edgeVoiceId]),
);

const EDGE_VOICE_BY_ID = new Map(
  CURATED_EDGE_TWIN_VOICES.map((v) => [v.id, v] as const),
);

const MURF_TWIN_BY_LOWER_ID = new Map(
  VOICE_TWIN_CATALOG.map((v) => [v.murfVoiceId.toLowerCase(), v] as const),
);

/**
 * Looks up known Murf twin definition (case-insensitive, stripping optional `(F)`/`(M)` suffixes).
 */
export function findVoiceTwinDefinition(
  murfVoiceId: string | null | undefined,
  dbTwins?: readonly VoiceTwinDefinition[],
): VoiceTwinDefinition | null {
  const clean = (murfVoiceId ?? "")
    .replace(/\s*\([MF]\)\s*$/i, "")
    .trim()
    .toLowerCase();
  if (!clean) return null;

  if (dbTwins && dbTwins.length > 0) {
    const dbMatch = dbTwins.find(
      (t) => t.murfVoiceId.trim().toLowerCase() === clean,
    );
    if (dbMatch) return dbMatch;
  }

  return MURF_TWIN_BY_LOWER_ID.get(clean) ?? null;
}

/**
 * Validates that a candidate Edge-TTS voice matches the Murf voice's gender and compatible language locale.
 */
export function validateVoiceTwinPairing(
  murfVoiceId: string | null | undefined,
  edgeVoiceId: string | null | undefined,
  dbTwins?: readonly VoiceTwinDefinition[],
): { valid: boolean; reason?: string; suggestedEdgeVoiceId: string } {
  const twinDef = findVoiceTwinDefinition(murfVoiceId, dbTwins);
  const suggested = twinDef?.edgeVoiceId ?? DEFAULT_EDGE_FALLBACK_VOICE_ID;
  const cleanEdge = edgeVoiceId?.trim() ?? "";

  if (!cleanEdge) {
    return {
      valid: false,
      reason: "Edge fallback voice ID is required.",
      suggestedEdgeVoiceId: suggested,
    };
  }

  const edgeMeta = EDGE_VOICE_BY_ID.get(cleanEdge);
  if (!twinDef || !edgeMeta) {
    return { valid: true, suggestedEdgeVoiceId: cleanEdge || suggested };
  }

  if (edgeMeta.gender !== twinDef.gender) {
    return {
      valid: false,
      reason: `Gender mismatch: ${twinDef.murfVoiceId} is ${twinDef.gender}, while ${edgeMeta.id} is ${edgeMeta.gender}.`,
      suggestedEdgeVoiceId: suggested,
    };
  }

  const murfLocale = twinDef.locale.trim().toLowerCase();
  const edgeLocale = edgeMeta.locale.trim().toLowerCase();
  if (murfLocale && edgeLocale && murfLocale !== edgeLocale) {
    return {
      valid: false,
      reason: `Locale mismatch: ${twinDef.murfVoiceId} (${twinDef.locale}) vs ${edgeMeta.id} (${edgeMeta.locale}).`,
      suggestedEdgeVoiceId: suggested,
    };
  }

  return { valid: true, suggestedEdgeVoiceId: cleanEdge };
}

/**
 * Resolves the Edge-TTS twin voice ID matching the active Murf voice (or a gender/locale-valid override).
 */
export function resolveEdgeTwinVoiceId(
  murfVoiceId: string | null | undefined,
  pairedEdgeVoiceOverride?: string | null,
  dbTwins?: readonly VoiceTwinDefinition[],
): string {
  const twinDef = findVoiceTwinDefinition(murfVoiceId, dbTwins);
  const mappedTwin = twinDef?.edgeVoiceId;
  const cleanOverride = pairedEdgeVoiceOverride?.trim() || "";

  if (cleanOverride) {
    const validation = validateVoiceTwinPairing(
      murfVoiceId,
      cleanOverride,
      dbTwins,
    );
    if (!validation.valid) {
      return mappedTwin ?? validation.suggestedEdgeVoiceId;
    }

    if (
      cleanOverride !== DEFAULT_EDGE_FALLBACK_VOICE_ID ||
      !mappedTwin ||
      mappedTwin === DEFAULT_EDGE_FALLBACK_VOICE_ID
    ) {
      return cleanOverride;
    }
  }

  return mappedTwin ?? (cleanOverride || DEFAULT_EDGE_FALLBACK_VOICE_ID);
}

/**
 * Computes warning tier (`ok` < 80%, `amber` 80%..94.9%, `critical` >= 95%) from monthly char counts.
 */
export function computeMurfQuotaSnapshot(
  usedChars: number,
  monthlyCap: number,
): {
  usedChars: number;
  monthlyCap: number;
  ratio: number;
  percentUsed: number;
  warningLevel: MurfWarningLevel;
} {
  const safeCap = Math.max(1000, monthlyCap || 100000);
  const safeUsed = Math.max(0, Math.round(usedChars));
  const ratio = safeUsed / safeCap;
  const percentUsed = Math.min(100, Math.round(ratio * 1000) / 10);
  const warningLevel: MurfWarningLevel =
    ratio >= MURF_HARD_SWITCH_THRESHOLD
      ? "critical"
      : ratio >= MURF_AMBER_THRESHOLD
        ? "amber"
        : "ok";

  return {
    usedChars: safeUsed,
    monthlyCap: safeCap,
    ratio,
    percentUsed,
    warningLevel,
  };
}
