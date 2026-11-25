/**
 * @file voice-twins.ts
 * @description Zero-dependency Murf Falcon 2.1 <-> Edge-TTS voice twin map and monthly quota math.
 *              Safe to import from both server routers and `"use client"` Preferences UI components.
 *
 * @responsibilities
 * - Define `MURF_EDGE_TWIN_MAP` and `CURATED_EDGE_TWIN_VOICES`.
 * - Resolve the paired Edge-TTS neural twin for any Murf voice ID or manual override.
 * - Compute monthly character quota ratio and warning tier (`ok` | `amber` | `critical`).
 *
 * @dependencies
 * - None (pure constants & arithmetic)
 *
 * @usedBy
 * - src/server/jarvis/voice/tts-router.ts
 * - src/components/admin/settings/preferences-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

export type MurfWarningLevel = "ok" | "amber" | "critical";

export const DEFAULT_EDGE_FALLBACK_VOICE_ID = "en-US-ChristopherNeural";
export const MURF_AMBER_THRESHOLD = 0.8;
export const MURF_HARD_SWITCH_THRESHOLD = 0.95;

export const MURF_EDGE_TWIN_MAP: Record<string, string> = {
  Terrell: "en-US-ChristopherNeural",
  Gordon: "en-GB-RyanNeural",
  Matthew: "en-IN-PrabhatNeural",
  Natalie: "en-US-AriaNeural",
};

export interface EdgeTwinVoiceOption {
  id: string;
  name: string;
  pairedWith?: string;
}

export const CURATED_EDGE_TWIN_VOICES: EdgeTwinVoiceOption[] = [
  {
    id: "en-US-ChristopherNeural",
    name: "Christopher (US Baritone — Terrell twin)",
    pairedWith: "Terrell",
  },
  {
    id: "en-GB-RyanNeural",
    name: "Ryan (UK Executive — Gordon twin)",
    pairedWith: "Gordon",
  },
  {
    id: "en-IN-PrabhatNeural",
    name: "Prabhat (IN Steady — Matthew twin)",
    pairedWith: "Matthew",
  },
  {
    id: "en-US-AriaNeural",
    name: "Aria (US Crisp — Natalie twin)",
    pairedWith: "Natalie",
  },
  {
    id: "en-IN-NeerjaNeural",
    name: "Neerja (IN Warm Alternate)",
  },
];

/**
 * Resolves the Edge-TTS twin voice ID matching the active Murf voice (or an explicit custom override).
 */
export function resolveEdgeTwinVoiceId(
  murfVoiceId: string | null | undefined,
  pairedEdgeVoiceOverride?: string | null,
): string {
  const cleanMurf = murfVoiceId?.trim() || "";
  const cleanOverride = pairedEdgeVoiceOverride?.trim() || "";
  const mappedTwin = cleanMurf ? MURF_EDGE_TWIN_MAP[cleanMurf] : undefined;

  if (
    cleanOverride &&
    (cleanOverride !== DEFAULT_EDGE_FALLBACK_VOICE_ID ||
      !mappedTwin ||
      mappedTwin === DEFAULT_EDGE_FALLBACK_VOICE_ID)
  ) {
    return cleanOverride;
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
