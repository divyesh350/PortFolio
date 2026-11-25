/**
 * @file voice-service.ts
 * @description Voice processing service for JARVIS.
 *              Transcribes inbound audio via Groq Whisper (whisper-large-v3-turbo),
 *              fetches/caches ElevenLabs voices merged with curated presets + Edge fallback,
 *              and synthesizes speech via ElevenLabs Flash v2.5 with automatic Redis cooldown
 *              failover to Microsoft Edge-TTS (en-US-ChristopherNeural).
 *
 * @responsibilities
 * - Transcribe inbound voice note or browser call audio buffers using Groq Whisper.
 * - Clean and cap outbound spoken text to guarantee rapid TTS completion.
 * - List available voices from ElevenLabs `/v1/voices` (24h Redis cache) + curated presets + Edge fallback.
 * - Synthesize speech via selected provider (`elevenlabs` or `edge`) for Telegram and live calls.
 * - On ElevenLabs 401, 429, or quota failure, record `cooldown:elevenlabs:tts` and fall back to Edge-TTS.
 *
 * @dependencies
 * - msedge-tts: Microsoft Edge keyless speech synthesis
 * - src/server/jarvis/circuit-breaker.ts: Redis client + cooldown tracking
 * - src/server/jarvis/provider-secret-service.ts: Encrypted secret resolution
 * - src/server/jarvis/voice-settings-repository.ts: Selected provider & voice settings
 * - src/server/jarvis/usage-log.ts: Telemetry logging
 *
 * @usedBy
 * - src/server/jarvis/telegram-webhook.ts
 * - src/server/jarvis/briefing-dispatcher.ts
 * - src/app/api/jarvis/voice-turn/route.ts
 * - src/app/api/jarvis/voices/route.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import {
  getUpstashRedisClient,
  isCoolingDown,
  setCooldown,
} from "./circuit-breaker";
import {
  type OptionalProviderPrismaClient,
  resolveIntegrationSecret,
  resolveProviderKey,
} from "./provider-secret-service";
import { recordApiUsage } from "./usage-log";
import {
  getJarvisSettings,
  type OptionalJarvisSettingsPrismaClient,
  type VoiceProvider,
} from "./voice-settings-repository";

export const ELEVENLABS_BASE_URL = "https://api.elevenlabs.io/v1";
export const ELEVENLABS_MODEL_ID = "eleven_flash_v2_5";
export const EDGE_FALLBACK_VOICE_ID = "en-US-ChristopherNeural";
export const ELEVENLABS_VOICES_CACHE_KEY = "elevenlabs:voices:cache";
export const ELEVENLABS_VOICES_CACHE_TTL_SECONDS = 24 * 60 * 60;

export interface VoiceOption {
  id: string;
  name: string;
  provider: VoiceProvider;
  category: string;
  description?: string;
}

export const CURATED_ELEVENLABS_VOICES: VoiceOption[] = [
  {
    id: "pNInz6obpgDQGcFmaJgB",
    name: "Adam",
    provider: "elevenlabs",
    category: "preset",
    description: "Deep, steady narrator",
  },
  {
    id: "JBFqnCBsd6RMkjVDRZzb",
    name: "George",
    provider: "elevenlabs",
    category: "preset",
    description: "Warm British executive",
  },
  {
    id: "21m00Tcm4TlvDq8ikWAM",
    name: "Rachel",
    provider: "elevenlabs",
    category: "preset",
    description: "Clear, conversational",
  },
  {
    id: "nPczCjzI2devNBz1zQrb",
    name: "Brian",
    provider: "elevenlabs",
    category: "preset",
    description: "Crisp, resonant anchor",
  },
];

export const EDGE_FALLBACK_VOICE_OPTION: VoiceOption = {
  id: EDGE_FALLBACK_VOICE_ID,
  name: "Christopher (Edge Fallback)",
  provider: "edge",
  category: "fallback",
  description: "Keyless Microsoft Edge neural voice",
};

export const DEFAULT_ELEVENLABS_VOICE_ID = CURATED_ELEVENLABS_VOICES[1]!.id; // George

/**
 * Truncates and cleans response text for natural, rapid spoken voice note replies.
 * Strips markdown and caps length at ~350 chars to finish safely within serverless timeouts.
 */
export function sanitizeForSpeech(fullText: string, maxChars = 350): string {
  if (!fullText) return "";

  const text = fullText
    .replace(/```[\s\S]*?```/g, "Code block omitted.")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*#_~>]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  if (text.length <= maxChars) {
    return text;
  }

  const truncated = text.slice(0, maxChars);
  const lastBoundary = Math.max(
    truncated.lastIndexOf("."),
    truncated.lastIndexOf("!"),
    truncated.lastIndexOf("?"),
  );

  if (lastBoundary > 100) {
    return truncated.slice(0, lastBoundary + 1);
  }

  return truncated.trim() + "...";
}

function inferAudioMimeType(filename: string, explicitMime?: string): string {
  if (explicitMime && explicitMime.trim()) {
    return explicitMime.split(";")[0]!.trim();
  }
  const lower = filename.toLowerCase();
  if (lower.endsWith(".webm")) return "audio/webm";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".m4a")) return "audio/mp4";
  return "audio/ogg";
}

/**
 * Transcribes audio using Groq Whisper Large v3 Turbo.
 */
export async function transcribeAudio(
  audioBuffer: Buffer,
  filename = "voice_note.oga",
  mimeType?: string,
): Promise<string> {
  const apiKey = await resolveProviderKey("groq");
  if (!apiKey) {
    recordApiUsage({
      surface: "transcription",
      operation: "transcribe",
      provider: "groq",
      model: "whisper-large-v3-turbo",
      latencyMs: 0,
      statusCode: 0,
      errorMessage: "missing_key",
    });
    throw new Error(
      "GROQ_API_KEY is not configured in database or environment. Cannot transcribe voice note.",
    );
  }

  const startTime = performance.now();
  const formData = new FormData();
  const blob = new Blob([new Uint8Array(audioBuffer)], {
    type: inferAudioMimeType(filename, mimeType),
  });
  formData.append("file", blob, filename);
  formData.append("model", "whisper-large-v3-turbo");

  const response = await fetch(
    "https://api.groq.com/openai/v1/audio/transcriptions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: formData,
    },
  );

  const latencyMs = Math.round(performance.now() - startTime);

  if (!response.ok) {
    recordApiUsage({
      surface: "transcription",
      operation: "transcribe",
      provider: "groq",
      model: "whisper-large-v3-turbo",
      latencyMs,
      statusCode: response.status,
      errorMessage: `HTTP ${response.status}`,
    });
    const errorText = await response.text();
    throw new Error(
      `Groq Whisper transcription failed (${response.status}): ${errorText}`,
    );
  }

  const data = (await response.json()) as { text?: string };
  recordApiUsage({
    surface: "transcription",
    operation: "transcribe",
    provider: "groq",
    model: "whisper-large-v3-turbo",
    latencyMs,
    statusCode: 200,
  });
  return (data.text || "").trim();
}

/**
 * Synthesizes speech using Microsoft Edge-TTS (en-US-ChristopherNeural).
 * Returns MP3 audio buffer.
 */
export async function synthesizeSpeech(text: string): Promise<Buffer> {
  const spokenText = sanitizeForSpeech(text);
  if (!spokenText) {
    throw new Error("Cannot synthesize speech from empty text.");
  }

  const startTime = performance.now();
  const tts = new MsEdgeTTS({
    connectionTimeoutMs: 6000,
    synthesisTimeoutMs: 15000,
  });

  await tts.setMetadata(
    EDGE_FALLBACK_VOICE_ID,
    OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3,
  );

  const { audioStream } = tts.toStream(spokenText);

  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];

    audioStream.on("data", (chunk: Buffer) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });

    audioStream.on("error", (err: Error) => {
      recordApiUsage({
        surface: "tts",
        operation: "synthesize",
        provider: "edge-tts",
        model: EDGE_FALLBACK_VOICE_ID,
        latencyMs: Math.round(performance.now() - startTime),
        statusCode: 500,
        errorMessage: "TTS_FAILED",
      });
      reject(err);
    });

    audioStream.on("close", () => {
      recordApiUsage({
        surface: "tts",
        operation: "synthesize",
        provider: "edge-tts",
        model: EDGE_FALLBACK_VOICE_ID,
        latencyMs: Math.round(performance.now() - startTime),
        statusCode: 200,
      });
      resolve(Buffer.concat(chunks));
    });
  });
}

function mergeVoiceOptions(fetched: VoiceOption[]): VoiceOption[] {
  const byId = new Map<string, VoiceOption>();

  for (const preset of CURATED_ELEVENLABS_VOICES) {
    byId.set(preset.id, preset);
  }
  for (const voice of fetched) {
    if (!byId.has(voice.id)) {
      byId.set(voice.id, voice);
    }
  }

  return [...Array.from(byId.values()), EDGE_FALLBACK_VOICE_OPTION];
}

/**
 * Lists ElevenLabs voices (cached 24h in Redis) merged with curated presets and Edge fallback.
 */
export async function listAvailableVoices(options?: {
  prisma?: OptionalProviderPrismaClient;
  fetchImpl?: typeof fetch;
  getRedis?: typeof getUpstashRedisClient;
}): Promise<VoiceOption[]> {
  const apiKey = await resolveIntegrationSecret("elevenlabs", options?.prisma);
  if (!apiKey) {
    return mergeVoiceOptions([]);
  }

  const getRedis = options?.getRedis ?? getUpstashRedisClient;
  const redis = await getRedis().catch(() => null);

  if (redis) {
    try {
      const cached = await redis.get<VoiceOption[]>(
        ELEVENLABS_VOICES_CACHE_KEY,
      );
      if (Array.isArray(cached) && cached.length > 0) {
        return mergeVoiceOptions(cached);
      }
    } catch {
      // Ignore cache miss/error
    }
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(`${ELEVENLABS_BASE_URL}/voices`, {
      method: "GET",
      headers: {
        "xi-api-key": apiKey,
      },
    });
    if (!res.ok) {
      return mergeVoiceOptions([]);
    }

    const payload = (await res.json()) as {
      voices?: Array<{
        voice_id?: string;
        name?: string;
        category?: string;
        labels?: Record<string, string>;
      }>;
    };

    const parsed: VoiceOption[] = (payload.voices ?? [])
      .filter(
        (v) => typeof v.voice_id === "string" && typeof v.name === "string",
      )
      .map((v) => ({
        id: v.voice_id!,
        name: v.name!,
        provider: "elevenlabs" as const,
        category: v.category || "library",
        description: v.labels
          ? Object.values(v.labels).slice(0, 2).join(" · ")
          : undefined,
      }));

    if (redis && parsed.length > 0) {
      try {
        await redis.set(ELEVENLABS_VOICES_CACHE_KEY, parsed, {
          ex: ELEVENLABS_VOICES_CACHE_TTL_SECONDS,
        });
      } catch {
        // Non-fatal
      }
    }

    return mergeVoiceOptions(parsed);
  } catch {
    return mergeVoiceOptions([]);
  }
}

/**
 * Clears the cached ElevenLabs voices list in Redis (e.g. when API key changes).
 */
export async function invalidateVoicesCache(
  getRedis: typeof getUpstashRedisClient = getUpstashRedisClient,
): Promise<void> {
  const redis = await getRedis().catch(() => null);
  if (redis) {
    await redis.del(ELEVENLABS_VOICES_CACHE_KEY).catch(() => {});
  }
}

function isElevenLabsCooldownTrigger(
  status: number,
  bodyText: string,
): boolean {
  if (status === 401 || status === 402 || status === 429) {
    return true;
  }
  const lower = bodyText.toLowerCase();
  return (
    lower.includes("quota") ||
    lower.includes("credit") ||
    lower.includes("rate_limit") ||
    lower.includes("limit_exceeded")
  );
}

async function requestElevenLabsTtsStream(options: {
  spokenText: string;
  voiceId: string;
  apiKey: string;
  outputFormat: "mp3_44100_128" | "pcm_24000";
  fetchImpl?: typeof fetch;
  setCooldownFn?: typeof setCooldown;
}): Promise<Response> {
  const fetchFn = options.fetchImpl ?? fetch;
  const setCooldownFn = options.setCooldownFn ?? setCooldown;
  const startTime = performance.now();

  const url = `${ELEVENLABS_BASE_URL}/text-to-speech/${encodeURIComponent(
    options.voiceId,
  )}/stream?output_format=${options.outputFormat}`;

  const res = await fetchFn(url, {
    method: "POST",
    headers: {
      "xi-api-key": options.apiKey,
      "Content-Type": "application/json",
      Accept: options.outputFormat === "pcm_24000" ? "audio/pcm" : "audio/mpeg",
    },
    body: JSON.stringify({
      text: options.spokenText,
      model_id: ELEVENLABS_MODEL_ID,
    }),
  });

  const latencyMs = Math.round(performance.now() - startTime);

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    if (isElevenLabsCooldownTrigger(res.status, errText)) {
      const ttl = res.status === 429 ? 300 : 3600;
      await setCooldownFn("elevenlabs", "tts", ttl);
    }

    recordApiUsage({
      surface: "tts",
      operation: "synthesize",
      provider: "elevenlabs",
      model: ELEVENLABS_MODEL_ID,
      latencyMs,
      statusCode: res.status,
      errorMessage: `HTTP ${res.status}`,
    });

    throw new Error(
      `ElevenLabs TTS failed (${res.status}): ${errText.slice(0, 160)}`,
    );
  }

  recordApiUsage({
    surface: "tts",
    operation: "synthesize",
    provider: "elevenlabs",
    model: ELEVENLABS_MODEL_ID,
    latencyMs,
    statusCode: 200,
  });

  return res;
}

export interface VoiceSynthesisDeps {
  prisma?: OptionalProviderPrismaClient & OptionalJarvisSettingsPrismaClient;
  fetchImpl?: typeof fetch;
  isCoolingDownFn?: typeof isCoolingDown;
  setCooldownFn?: typeof setCooldown;
  edgeSynthesizeFn?: typeof synthesizeSpeech;
}

/**
 * Synthesizes an MP3 Buffer using the selected voice settings (ElevenLabs Flash v2.5 with Edge fallback).
 * Shared by Telegram webhook replies and voice briefings.
 */
export async function synthesizeSelectedSpeech(
  text: string,
  deps?: VoiceSynthesisDeps,
): Promise<{
  buffer: Buffer;
  provider: VoiceProvider;
  voiceId: string;
}> {
  const spokenText = sanitizeForSpeech(text);
  if (!spokenText) {
    throw new Error("Cannot synthesize speech from empty text.");
  }

  const edgeFn = deps?.edgeSynthesizeFn ?? synthesizeSpeech;
  const checkCooldown = deps?.isCoolingDownFn ?? isCoolingDown;
  const settings = await getJarvisSettings(deps?.prisma);

  if (settings.activeVoiceProvider === "elevenlabs") {
    const cooling = await checkCooldown("elevenlabs", "tts").catch(() => false);
    const apiKey = cooling
      ? null
      : await resolveIntegrationSecret("elevenlabs", deps?.prisma);

    if (apiKey) {
      const voiceId = settings.elevenLabsVoiceId || DEFAULT_ELEVENLABS_VOICE_ID;
      try {
        const res = await requestElevenLabsTtsStream({
          spokenText,
          voiceId,
          apiKey,
          outputFormat: "mp3_44100_128",
          fetchImpl: deps?.fetchImpl,
          setCooldownFn: deps?.setCooldownFn,
        });
        const arrayBuf = await res.arrayBuffer();
        return {
          buffer: Buffer.from(arrayBuf),
          provider: "elevenlabs",
          voiceId,
        };
      } catch (err) {
        console.warn(
          "[VoiceService] ElevenLabs MP3 synthesis failed, falling back to Edge-TTS:",
          err,
        );
      }
    }
  }

  const buffer = await edgeFn(spokenText);
  return {
    buffer,
    provider: "edge",
    voiceId: EDGE_FALLBACK_VOICE_ID,
  };
}

export type LiveVoiceSynthesisResult =
  | {
      format: "pcm_24000";
      sampleRate: 24000;
      stream: ReadableStream<Uint8Array>;
      provider: "elevenlabs";
      voiceId: string;
    }
  | {
      format: "mp3";
      buffer: Buffer;
      provider: "edge";
      voiceId: string;
    };

/**
 * Synthesizes live-call audio: streams raw `pcm_24000` chunks from ElevenLabs Flash v2.5,
 * or returns a full Edge-TTS MP3 buffer on Edge selection, missing key, or ElevenLabs 401/429/quota.
 */
export async function synthesizeSelectedLiveAudio(
  text: string,
  deps?: VoiceSynthesisDeps,
): Promise<LiveVoiceSynthesisResult> {
  const spokenText = sanitizeForSpeech(text, 600);
  if (!spokenText) {
    throw new Error("Cannot synthesize speech from empty text.");
  }

  const edgeFn = deps?.edgeSynthesizeFn ?? synthesizeSpeech;
  const checkCooldown = deps?.isCoolingDownFn ?? isCoolingDown;
  const settings = await getJarvisSettings(deps?.prisma);

  if (settings.activeVoiceProvider === "elevenlabs") {
    const cooling = await checkCooldown("elevenlabs", "tts").catch(() => false);
    const apiKey = cooling
      ? null
      : await resolveIntegrationSecret("elevenlabs", deps?.prisma);

    if (apiKey) {
      const voiceId = settings.elevenLabsVoiceId || DEFAULT_ELEVENLABS_VOICE_ID;
      try {
        const res = await requestElevenLabsTtsStream({
          spokenText,
          voiceId,
          apiKey,
          outputFormat: "pcm_24000",
          fetchImpl: deps?.fetchImpl,
          setCooldownFn: deps?.setCooldownFn,
        });
        if (res.body) {
          return {
            format: "pcm_24000",
            sampleRate: 24000,
            stream: res.body,
            provider: "elevenlabs",
            voiceId,
          };
        }
      } catch (err) {
        console.warn(
          "[VoiceService] ElevenLabs PCM stream failed, falling back to Edge-TTS:",
          err,
        );
      }
    }
  }

  const buffer = await edgeFn(spokenText);
  return {
    format: "mp3",
    buffer,
    provider: "edge",
    voiceId: EDGE_FALLBACK_VOICE_ID,
  };
}
