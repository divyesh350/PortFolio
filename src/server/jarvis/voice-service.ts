/**
 * @file voice-service.ts
 * @description Voice processing service for JARVIS.
 *              Transcribes inbound audio via Groq Whisper (whisper-large-v3-turbo),
 *              fetches/caches Murf Falcon 2.1 voices merged with curated presets + Edge fallback,
 *              and synthesizes MP3 speech via Murf Falcon 2.1 with automatic Redis cooldown
 *              failover to Microsoft Edge-TTS (en-US-ChristopherNeural).
 *
 * @responsibilities
 * - Transcribe inbound voice note or browser call audio buffers using Groq Whisper.
 * - Clean and cap outbound spoken text to guarantee rapid TTS completion.
 * - List available voices from Murf `/v1/speech/voices?model=falcon-2.1` (24h Redis cache) + presets + Edge fallback.
 * - Synthesize speech via selected provider (`murf` or `edge`) for Telegram and live voice calls.
 * - On Murf 401, 429, or credit exhaustion, record `cooldown:murf:tts` and fall back to Edge-TTS.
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
import type { HotJarvisTurnContext } from "./hot-cache";
import {
  type OptionalProviderPrismaClient,
  resolveIntegrationSecret,
  resolveProviderKey,
} from "./provider-secret-service";
import { recordApiUsage, scheduleBackgroundTask } from "./usage-log";
import {
  getJarvisSettings,
  type OptionalJarvisSettingsPrismaClient,
  type VoiceProvider,
} from "./voice-settings-repository";
import {
  CURATED_EDGE_TWIN_VOICES,
  DEFAULT_EDGE_FALLBACK_VOICE_ID,
  incrementMurfMonthlyUsageInAfter,
  resolveTtsDispatchPlan,
  type TtsChannel,
} from "./voice/tts-router";

export { CURATED_EDGE_TWIN_VOICES };

export const MURF_STREAM_URL = "https://global.api.murf.ai/v1/speech/stream";
export const MURF_IN_STREAM_URL = "https://in.api.murf.ai/v1/speech/stream";
export const MURF_VOICES_URL =
  "https://api.murf.ai/v1/speech/voices?model=falcon-2.1";
export const MURF_MODEL_ID = "falcon-2.1";
export const MURF_SAMPLE_RATE = 24000;
export const EDGE_FALLBACK_VOICE_ID = "en-US-ChristopherNeural";
export const MURF_VOICES_CACHE_KEY = "murf:voices:cache";
export const MURF_VOICES_CACHE_TTL_SECONDS = 24 * 60 * 60;
export const GROQ_WHISPER_DOMAIN_PROMPT =
  "Divyesh, JARVIS, Mezudion, Fresh Pallet, ProInfra, Bengaluru, rupees, paise, loan, EMI, gym, habit, task, reminder, QStash, Neon, Redis, Vercel.";

/**
 * Returns the configured Murf streaming endpoint (`MURF_STREAM_URL` override or global default).
 */
export function resolveMurfStreamUrl(): string {
  return process.env.MURF_STREAM_URL?.trim() || MURF_STREAM_URL;
}

export interface VoiceOption {
  id: string;
  name: string;
  provider: VoiceProvider;
  category: string;
  description?: string;
}

export const CURATED_MURF_VOICES: VoiceOption[] = [
  {
    id: "Gordon",
    name: "Gordon",
    provider: "murf",
    category: "preset",
    description: "Warm British executive (Falcon 2.1)",
  },
  {
    id: "Matthew",
    name: "Matthew",
    provider: "murf",
    category: "preset",
    description: "Steady conversational narrator (Falcon 2.1)",
  },
  {
    id: "Natalie",
    name: "Natalie",
    provider: "murf",
    category: "preset",
    description: "Crisp operator voice (Falcon 2.1)",
  },
  {
    id: "Terrell",
    name: "Terrell",
    provider: "murf",
    category: "preset",
    description: "Deep baritone anchor (Falcon 2.1)",
  },
];

export const EDGE_FALLBACK_VOICE_OPTION: VoiceOption = {
  id: EDGE_FALLBACK_VOICE_ID,
  name: "Christopher (Edge Fallback)",
  provider: "edge",
  category: "fallback",
  description: "Keyless Microsoft Edge neural voice",
};

export const DEFAULT_MURF_VOICE_ID = CURATED_MURF_VOICES[0]!.id; // Gordon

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

const WHISPER_UPLOAD_EXTENSIONS = new Set([
  "flac",
  "mp3",
  "mp4",
  "mpeg",
  "mpga",
  "m4a",
  "ogg",
  "wav",
  "webm",
]);

/**
 * Groq Whisper accepts `ogg` and rejects Telegram's `.oga` voice-note extension
 * even when the bytes are Ogg Opus. Map those names before upload.
 */
export function toWhisperUploadName(filename: string): string {
  const trimmed = filename.trim() || "voice_note.ogg";
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  const dot = base.lastIndexOf(".");
  const ext = dot >= 0 ? base.slice(dot + 1).toLowerCase() : "";

  if (ext === "oga" || ext === "opus") {
    return `${base.slice(0, dot)}.ogg`;
  }
  if (!WHISPER_UPLOAD_EXTENSIONS.has(ext)) {
    return "voice_note.ogg";
  }
  return base;
}

function inferAudioMimeType(filename: string, explicitMime?: string): string {
  if (explicitMime && explicitMime.trim()) {
    return explicitMime.split(";")[0]!.trim();
  }
  const lower = filename.toLowerCase();
  if (lower.endsWith(".webm")) return "audio/webm";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".m4a") || lower.endsWith(".mp4")) return "audio/mp4";
  if (lower.endsWith(".flac")) return "audio/flac";
  return "audio/ogg";
}

export interface WhisperTranscriptionResult {
  text: string;
  sttMs: number;
}

/**
 * Transcribes audio using Groq Whisper Large v3 Turbo and returns exact round-trip ms.
 */
export async function transcribeAudioWithTiming(
  audioBuffer: Buffer,
  filename = "voice_note.ogg",
  mimeType?: string,
  deps?: {
    prisma?: OptionalProviderPrismaClient;
    fetchImpl?: typeof fetch;
    apiKey?: string | null;
  },
): Promise<WhisperTranscriptionResult> {
  const apiKey =
    deps && deps.apiKey !== undefined
      ? deps.apiKey
      : await resolveProviderKey("groq", deps?.prisma as never);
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
  const uploadName = toWhisperUploadName(filename);
  const formData = new FormData();
  const file = new File([new Uint8Array(audioBuffer)], uploadName, {
    type: inferAudioMimeType(uploadName, mimeType),
  });
  formData.append("file", file);
  formData.append("model", "whisper-large-v3-turbo");
  formData.append("prompt", GROQ_WHISPER_DOMAIN_PROMPT);

  const fetchFn = deps?.fetchImpl ?? fetch;
  const response = await fetchFn(
    "https://api.groq.com/openai/v1/audio/transcriptions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: formData,
    },
  );

  if (!response.ok) {
    const latencyMs = Math.round(performance.now() - startTime);
    const errText = await response.text().catch(() => "");
    recordApiUsage({
      surface: "transcription",
      operation: "transcribe",
      provider: "groq",
      model: "whisper-large-v3-turbo",
      latencyMs,
      statusCode: response.status,
      errorMessage: `HTTP ${response.status}: ${errText.slice(0, 120)}`,
    });
    throw new Error(
      `Groq Whisper transcription failed (${response.status}): ${errText.slice(0, 200)}`,
    );
  }

  const payload = (await response.json()) as { text?: string };
  const sttMs = Math.round(performance.now() - startTime);

  recordApiUsage({
    surface: "transcription",
    operation: "transcribe",
    provider: "groq",
    model: "whisper-large-v3-turbo",
    latencyMs: sttMs,
    statusCode: 200,
  });

  return {
    text: (payload.text || "").trim(),
    sttMs,
  };
}

/**
 * Transcribes audio using Groq Whisper Large v3 Turbo.
 */
export async function transcribeAudio(
  audioBuffer: Buffer,
  filename = "voice_note.ogg",
  mimeType?: string,
): Promise<string> {
  const { text } = await transcribeAudioWithTiming(
    audioBuffer,
    filename,
    mimeType,
  );
  return text;
}

/**
 * Keyless Microsoft Edge neural speech synthesis returning MP3 audio Buffer.
 */
export const VOICE_PREVIEW_PHRASE = "Jarvis online. All systems operational.";

export async function synthesizeEdgeSpeech(
  text: string,
  voiceId: string = EDGE_FALLBACK_VOICE_ID,
): Promise<Buffer> {
  const spokenText = sanitizeForSpeech(text);
  if (!spokenText) {
    throw new Error("Cannot synthesize speech from empty text.");
  }

  const startTime = performance.now();
  const tts = new MsEdgeTTS();
  await tts.setMetadata(voiceId, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);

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
        model: voiceId,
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
        model: voiceId,
        latencyMs: Math.round(performance.now() - startTime),
        statusCode: 200,
      });
      resolve(Buffer.concat(chunks));
    });
  });
}

/** Keyless Edge synthesis using the specified or default Christopher neural voice. */
export async function synthesizeSpeech(
  text: string,
  voiceId: string = EDGE_FALLBACK_VOICE_ID,
): Promise<Buffer> {
  return synthesizeEdgeSpeech(text, voiceId);
}

function mergeVoiceOptions(fetched: VoiceOption[]): VoiceOption[] {
  const byId = new Map<string, VoiceOption>();

  for (const preset of CURATED_MURF_VOICES) {
    byId.set(preset.id, preset);
  }
  for (const voice of fetched) {
    if (!byId.has(voice.id)) {
      byId.set(voice.id, voice);
    }
  }

  return [...Array.from(byId.values()), EDGE_FALLBACK_VOICE_OPTION];
}

interface MurfApiVoiceItem {
  voiceId?: string;
  displayName?: string;
  locale?: string;
  gender?: string;
  description?: string;
}

/**
 * Lists Murf Falcon 2.1 voices (cached 24h in Redis) merged with curated presets and Edge fallback.
 */
export async function listAvailableVoices(options?: {
  prisma?: OptionalProviderPrismaClient;
  fetchImpl?: typeof fetch;
  getRedis?: typeof getUpstashRedisClient;
}): Promise<VoiceOption[]> {
  const apiKey = await resolveIntegrationSecret("murf", options?.prisma);
  if (!apiKey) {
    return mergeVoiceOptions([]);
  }

  const getRedis = options?.getRedis ?? getUpstashRedisClient;
  const redis = await getRedis().catch(() => null);

  if (redis) {
    try {
      const cached = await redis.get<VoiceOption[]>(MURF_VOICES_CACHE_KEY);
      if (Array.isArray(cached) && cached.length > 0) {
        return mergeVoiceOptions(cached);
      }
    } catch {
      // Ignore cache miss/error
    }
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(MURF_VOICES_URL, {
      method: "GET",
      headers: {
        "api-key": apiKey,
      },
    });
    if (!res.ok) {
      return mergeVoiceOptions([]);
    }

    const payload = (await res.json()) as
      | MurfApiVoiceItem[]
      | { voices?: MurfApiVoiceItem[]; data?: MurfApiVoiceItem[] };
    const rawVoices = Array.isArray(payload)
      ? payload
      : (payload.voices ?? payload.data ?? []);

    const parsed: VoiceOption[] = rawVoices
      .filter(
        (v) =>
          typeof v.voiceId === "string" &&
          v.voiceId.trim().length > 0 &&
          typeof v.displayName === "string",
      )
      .map((v) => ({
        id: v.voiceId!,
        name: v.displayName!,
        provider: "murf" as const,
        category: v.locale || v.gender || "falcon-2.1",
        description:
          v.description ||
          [v.gender, v.locale].filter(Boolean).join(" · ") ||
          undefined,
      }));

    if (redis && parsed.length > 0) {
      try {
        await redis.set(MURF_VOICES_CACHE_KEY, parsed, {
          ex: MURF_VOICES_CACHE_TTL_SECONDS,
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
 * Clears the cached Murf voices list in Redis (e.g. when API key changes).
 */
export async function invalidateVoicesCache(
  getRedis: typeof getUpstashRedisClient = getUpstashRedisClient,
): Promise<void> {
  const redis = await getRedis().catch(() => null);
  if (redis) {
    await redis.del(MURF_VOICES_CACHE_KEY).catch(() => {});
  }
}

function isMurfCooldownTrigger(status: number, bodyText: string): boolean {
  if (status === 401 || status === 402 || status === 429 || status >= 500) {
    return true;
  }
  const lower = bodyText.toLowerCase();
  return (
    lower.includes("quota") ||
    lower.includes("credit") ||
    lower.includes("insufficient") ||
    lower.includes("rate_limit") ||
    lower.includes("limit_exceeded")
  );
}

async function requestMurfTtsStream(options: {
  spokenText: string;
  voiceId: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  setCooldownFn?: typeof setCooldown;
}): Promise<Response> {
  const fetchFn = options.fetchImpl ?? fetch;
  const setCooldownFn = options.setCooldownFn ?? setCooldown;
  const startTime = performance.now();

  const res = await fetchFn(resolveMurfStreamUrl(), {
    method: "POST",
    headers: {
      "api-key": options.apiKey,
      "Content-Type": "application/json",
      // Murf negotiates the body `format` itself. Accept: audio/mpeg returns HTTP 406.
    },
    body: JSON.stringify({
      text: options.spokenText,
      voiceId: options.voiceId,
      model: MURF_MODEL_ID,
      format: "MP3",
      sampleRate: MURF_SAMPLE_RATE,
    }),
  });

  const latencyMs = Math.round(performance.now() - startTime);

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    if (isMurfCooldownTrigger(res.status, errText)) {
      const ttl = res.status === 429 ? 300 : 3600;
      await setCooldownFn("murf", "tts", ttl);
    }

    recordApiUsage({
      surface: "tts",
      operation: "synthesize",
      provider: "murf",
      model: MURF_MODEL_ID,
      latencyMs,
      statusCode: res.status,
      errorMessage: `HTTP ${res.status}`,
    });

    throw new Error(
      `Murf TTS failed (${res.status}): ${errText.slice(0, 160)}`,
    );
  }

  recordApiUsage({
    surface: "tts",
    operation: "synthesize",
    provider: "murf",
    model: MURF_MODEL_ID,
    latencyMs,
    statusCode: 200,
  });

  return res;
}

export interface VoiceSynthesisDeps {
  prisma?: OptionalProviderPrismaClient & OptionalJarvisSettingsPrismaClient;
  hotContext?: HotJarvisTurnContext | null;
  fetchImpl?: typeof fetch;
  isCoolingDownFn?: typeof isCoolingDown;
  setCooldownFn?: typeof setCooldown;
  edgeSynthesizeFn?: (text: string, voiceId?: string) => Promise<Buffer>;
  channel?: TtsChannel;
  getRedisFn?: typeof getUpstashRedisClient;
  getMonthlyUsageFn?: (opts?: {
    getRedisFn?: typeof getUpstashRedisClient;
  }) => Promise<number>;
  incrementMonthlyUsageFn?: (
    charCount: number,
    opts?: { getRedisFn?: typeof getUpstashRedisClient },
  ) => Promise<number | null>;
  skipQuotaTracking?: boolean;
}

async function prepareTtsExecution(
  deps: VoiceSynthesisDeps | undefined,
  defaultChannel: TtsChannel,
) {
  const edgeFn =
    deps?.edgeSynthesizeFn ??
    ((edgeText: string, edgeVoiceId?: string) =>
      synthesizeSpeech(
        edgeText,
        edgeVoiceId ?? DEFAULT_EDGE_FALLBACK_VOICE_ID,
      ));
  const settings =
    deps?.hotContext?.settings ?? (await getJarvisSettings(deps?.prisma));

  const murfApiKey =
    settings.activeVoiceProvider === "murf"
      ? deps?.hotContext
        ? deps.hotContext.providerKeys.murf
        : await resolveIntegrationSecret("murf", deps?.prisma)
      : null;

  const plan = await resolveTtsDispatchPlan({
    settings,
    channel: deps?.channel ?? defaultChannel,
    hasMurfKey: Boolean(murfApiKey),
    usedChars: deps?.hotContext?.murfUsageChars,
    isMurfCoolingDown: deps?.hotContext?.murfCoolingDown,
    isCoolingDownFn: deps?.isCoolingDownFn,
    getRedisFn: deps?.getRedisFn,
    getMonthlyUsageFn: deps?.getMonthlyUsageFn,
  });

  return { edgeFn, murfApiKey, plan };
}

/**
 * Synthesizes an MP3 Buffer using the usage-aware Murf/Edge twin router.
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

  const { edgeFn, murfApiKey, plan } = await prepareTtsExecution(
    deps,
    "telegram",
  );

  if (plan.provider === "murf" && murfApiKey) {
    try {
      const res = await requestMurfTtsStream({
        spokenText,
        voiceId: plan.murfVoiceId,
        apiKey: murfApiKey,
        fetchImpl: deps?.fetchImpl,
        setCooldownFn: deps?.setCooldownFn,
      });
      const arrayBuf = await res.arrayBuffer();
      if (!deps?.skipQuotaTracking) {
        const incFn =
          deps?.incrementMonthlyUsageFn ?? incrementMurfMonthlyUsageInAfter;
        scheduleBackgroundTask(
          incFn(spokenText.length, { getRedisFn: deps?.getRedisFn }),
        );
      }
      return {
        buffer: Buffer.from(arrayBuf),
        provider: "murf",
        voiceId: plan.murfVoiceId,
      };
    } catch (err) {
      console.warn(
        "[VoiceService] Murf MP3 synthesis failed, falling back to Edge-TTS twin:",
        err,
      );
    }
  }

  const buffer = await edgeFn(spokenText, plan.edgeVoiceId);
  return {
    buffer,
    provider: "edge",
    voiceId: plan.edgeVoiceId,
  };
}

export type LiveVoiceSynthesisResult =
  | {
      format: "mp3";
      sampleRate: 24000;
      stream: ReadableStream<Uint8Array>;
      provider: "murf";
      voiceId: string;
      ttfbMs: number;
    }
  | {
      format: "mp3";
      buffer: Buffer;
      provider: "edge";
      voiceId: string;
      ttfbMs: number;
    };

/**
 * Pulls the first non-empty audio chunk so Murf TTFB is known before HTTP headers
 * are sent, then replays that chunk ahead of the remaining upstream stream.
 */
async function readFirstChunkAndWrapStream(
  body: ReadableStream<Uint8Array>,
  startTime: number,
): Promise<{
  stream: ReadableStream<Uint8Array>;
  ttfbMs: number;
} | null> {
  const reader = body.getReader();
  let firstChunk: Uint8Array | null = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      firstChunk = value;
      break;
    }
  }

  if (!firstChunk) {
    reader.releaseLock();
    return null;
  }

  const ttfbMs = Math.max(0, Math.round(performance.now() - startTime));
  let pushedFirst = false;

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!pushedFirst) {
        pushedFirst = true;
        controller.enqueue(firstChunk);
        return;
      }
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) {
            controller.close();
            return;
          }
          if (value && value.byteLength > 0) {
            controller.enqueue(value);
            return;
          }
        }
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => {});
    },
  });

  return { stream, ttfbMs };
}

/**
 * Synthesizes live-call MP3 audio: pipes Murf Falcon 2.1 `audio/mpeg` stream directly,
 * or returns the paired Edge-TTS twin MP3 buffer on Edge selection, >=95% cap, or Murf error.
 */
export async function synthesizeSelectedLiveAudio(
  text: string,
  deps?: VoiceSynthesisDeps,
): Promise<LiveVoiceSynthesisResult> {
  const spokenText = sanitizeForSpeech(text, 600);
  if (!spokenText) {
    throw new Error("Cannot synthesize speech from empty text.");
  }

  const { edgeFn, murfApiKey, plan } = await prepareTtsExecution(deps, "live");

  if (plan.provider === "murf" && murfApiKey) {
    try {
      const murfStart = performance.now();
      const res = await requestMurfTtsStream({
        spokenText,
        voiceId: plan.murfVoiceId,
        apiKey: murfApiKey,
        fetchImpl: deps?.fetchImpl,
        setCooldownFn: deps?.setCooldownFn,
      });
      if (res.body) {
        const wrapped = await readFirstChunkAndWrapStream(res.body, murfStart);
        if (!wrapped) {
          throw new Error("Murf TTS returned an empty audio stream.");
        }
        if (!deps?.skipQuotaTracking) {
          const incFn =
            deps?.incrementMonthlyUsageFn ?? incrementMurfMonthlyUsageInAfter;
          scheduleBackgroundTask(
            incFn(spokenText.length, { getRedisFn: deps?.getRedisFn }),
          );
        }
        return {
          format: "mp3",
          sampleRate: MURF_SAMPLE_RATE,
          stream: wrapped.stream,
          provider: "murf",
          voiceId: plan.murfVoiceId,
          ttfbMs: wrapped.ttfbMs,
        };
      }
    } catch (err) {
      console.warn(
        "[VoiceService] Murf audio stream failed, falling back to Edge-TTS twin:",
        err,
      );
    }
  }

  const edgeStart = performance.now();
  const buffer = await edgeFn(spokenText, plan.edgeVoiceId);
  const ttfbMs = Math.max(0, Math.round(performance.now() - edgeStart));
  return {
    format: "mp3",
    buffer,
    provider: "edge",
    voiceId: plan.edgeVoiceId,
    ttfbMs,
  };
}

/**
 * Admin voice preview: synthesizes the selected engine without failover or persisting settings.
 */
export async function synthesizeAdminVoicePreview(input: {
  provider: VoiceProvider;
  voiceId: string | null;
}): Promise<Buffer> {
  const spokenText = sanitizeForSpeech(VOICE_PREVIEW_PHRASE);
  if (!spokenText) {
    throw new Error("Cannot synthesize speech from empty text.");
  }

  if (input.provider === "murf") {
    const cooling = await isCoolingDown("murf", "tts").catch(() => false);
    if (cooling) {
      throw new Error(
        "Murf TTS is temporarily cooling down. Try again in a few minutes.",
      );
    }
    const apiKey = await resolveIntegrationSecret("murf");
    if (!apiKey) {
      throw new Error(
        "Murf API key is not configured. Add it on Keys → Voice & Search.",
      );
    }
    const voiceId = input.voiceId?.trim() || DEFAULT_MURF_VOICE_ID;
    const res = await requestMurfTtsStream({
      spokenText,
      voiceId,
      apiKey,
    });
    return Buffer.from(await res.arrayBuffer());
  }

  const edgeVoice = input.voiceId?.trim() || EDGE_FALLBACK_VOICE_ID;
  return synthesizeEdgeSpeech(spokenText, edgeVoice);
}
