/**
 * @file voice-provider.ts
 * @description Core TypeScript contracts, error classification, and client-side
 *              fallback registry for the unified VoiceProvider abstraction layer.
 *
 * @responsibilities
 * - Define VoiceProviderName across server (Fish Audio, Murf, ElevenLabs, OpenAI,
 *   Azure, Google, Edge TTS) and client (Kokoro, Browser Speech Synthesis).
 * - Define TTSRequest, TTSResponse, FallbackConfig, VoiceAgentSession, and Health/Usage DTOs.
 * - Provide ClientVoiceProviderRegistry for browser-side fallback chains.
 *
 * @author Divyesh
 * @created 2026-12-15
 */

export type ServerVoiceProviderName =
  | "cartesia"
  | "fish-audio"
  | "murf"
  | "elevenlabs"
  | "openai"
  | "azure"
  | "google"
  | "edge-tts";

export type ClientVoiceProviderName = "kokoro" | "browser-speech-synthesis";

export type VoiceProviderName =
  ServerVoiceProviderName | ClientVoiceProviderName;

export type VoiceUseCase = "tts" | "streaming" | "realtime" | "voice-agent";

export interface TTSRequest {
  text: string;
  voiceId?: string;
  model?: string;
  format?: "mp3" | "wav" | "opus";
  speed?: number;
  latency?: "normal" | "balanced" | "low";
  provider?: VoiceProviderName | "auto";
  useCase?: VoiceUseCase;
  isLiveCall?: boolean;
  signal?: AbortSignal;
}

export interface TTSResponse {
  audio: Uint8Array;
  provider: VoiceProviderName;
  model: string;
  voiceId: string;
  latencyMs: number;
  contentType: string;
  fallbackCount: number;
  cached?: boolean;
  traceId?: string;
}

export interface StreamingTTSChunk {
  type: "meta" | "audio" | "done" | "error";
  provider?: VoiceProviderName;
  fallbackCount?: number;
  chunk?: Uint8Array;
  detail?: string;
}

export interface TurnDetectionConfig {
  type: "server_vad" | "semantic_vad";
  threshold: number;
  prefixPaddingMs: number;
  silenceDurationMs: number;
}

export interface LiveCallConfig {
  autoSendCapMs: number;
  autoSendExtendedMs: number;
  autoSendAbsoluteMs: number;
  maxUtteranceMs: number;
  utteranceCeilingMs: number;
  noCaptionCapMs: number;
  micAutoGainControl: boolean;
  bargeInMinEnergy: number;
  bargeInSustainMs: number;
}

export const DEFAULT_LIVE_CALL_CONFIG: LiveCallConfig = {
  autoSendCapMs: 1600,
  autoSendExtendedMs: 2400,
  autoSendAbsoluteMs: 3000,
  maxUtteranceMs: 20000,
  utteranceCeilingMs: 12000,
  noCaptionCapMs: 6000,
  micAutoGainControl: false,
  bargeInMinEnergy: 0.32,
  bargeInSustainMs: 450,
};

export interface VoiceProviderOverrides {
  tts: string;
  streaming: string;
  realtime: string;
  "voice-agent": string;
  stt: string;
}

export interface RealtimeConnectionConfig {
  provider?: VoiceProviderName | "auto";
  model?: string;
  voiceId?: string;
  agentId?: string;
  systemPrompt?: string;
  language?: string;
  turnDetection?: Partial<TurnDetectionConfig>;
  inputAudioFormat?: "pcm16" | "g711_ulaw" | "g711_alaw";
  outputAudioFormat?: "pcm16" | "g711_ulaw" | "mp3";
}

export interface RealtimeTokenResponse {
  provider: string;
  mode: string;
  websocketUrl: string;
  token: string;
  agentId?: string | null;
  expiresAt: string;
  sttToken?: string | null;
  sttWebsocketUrl?: string | null;
  fallbackCount?: number;
}

export interface STTRequest {
  file: Blob;
  filename?: string;
  provider?: string;
  language?: string;
  diarize?: boolean;
}

export interface STTResponse {
  text: string;
  provider: string;
  model: string;
  latencyMs: number;
  languageCode?: string | null;
  fallbackCount?: number;
  speakers?: Array<{ speakerId: string }>;
}

export interface RealtimeTTSConnection {
  readonly provider: string;
  readonly mode: string;
  sendText: (
    text: string,
    opts?: { voiceId?: string; model?: string; provider?: VoiceProviderName },
  ) => void;
  sendAudioChunk?: (base64Pcm: string) => void;
  sendFlush: () => void;
  interrupt?: () => void;
  close: () => void;
  onAudioChunk: (cb: (chunk: Uint8Array, provider: string) => void) => void;
  onTranscript?: (cb: (text: string, isFinal: boolean) => void) => void;
  onError?: (cb: (detail: string) => void) => void;
}

export interface VoiceInfo {
  id: string;
  name: string;
  provider: VoiceProviderName;
  language: string;
  gender?: string | null;
  previewUrl?: string | null;
  cloned?: boolean;
}

export interface VoiceAgentConfig {
  name: string;
  systemPrompt: string;
  voiceId?: string;
  model?: string;
  tools?: Array<Record<string, unknown>>;
  metadata?: Record<string, unknown>;
}

export interface VoiceAgentSession {
  mode: "voice-agent" | "unified-tts";
  sessionId: string;
  agentId: string;
  provider: VoiceProviderName | string;
  token: string;
  expiresAt: string;
  websocketUrl?: string | null;
}

export interface VoiceProviderHealth {
  provider: VoiceProviderName | string;
  healthy: boolean;
  configured: boolean;
  secret_source?: "db" | "env" | "none";
  latency_ms?: number | null;
  circuit_open?: boolean;
  supports_streaming?: boolean;
  supports_realtime?: boolean;
  supports_voice_cloning?: boolean;
  supports_voice_agents?: boolean;
  detail?: string;
}

export interface VoiceHealthResponse {
  activeProvider: string;
  fallbackEnabled: boolean;
  fallbackOrder: string[];
  providers: Record<string, VoiceProviderHealth>;
}

export interface VoiceProviderUsage {
  provider: string;
  configured: boolean;
  requestsMonth: number;
  charactersMonth: number;
  errorsMonth: number;
  monthlyCharCap: number | null;
  capReached: boolean;
  reservedForLiveCall: boolean;
}

export interface VoiceUsageResponse {
  month: string;
  activeProvider: string;
  fallbackOrder: string[];
  providers: Record<string, VoiceProviderUsage>;
}

export interface FallbackConfig {
  presence?: "silent" | "essential" | "companion";
  quietStart?: number;
  quietEnd?: number;
  gender?: "female" | "male";
  enabled: boolean;
  maxFallbacks: number;
  timeoutMs: number;
  fallbackOn: {
    rateLimit: boolean;
    serverError: boolean;
    timeout: boolean;
    quotaExceeded: boolean;
    networkError: boolean;
    authenticationError: boolean;
  };
  preferredOrder: VoiceProviderName[];
  sttOrder?: string[];
  providerOverrides?: VoiceProviderOverrides;
  turnDetection?: TurnDetectionConfig;
  excludedProviders: VoiceProviderName[];
  providerVoices?: Record<string, string>;
  providerModels?: Record<string, string>;
  speechLocale?: string;
  liveCall?: LiveCallConfig;
}

export const DEFAULT_FALLBACK_CONFIG: FallbackConfig = {
  enabled: true,
  maxFallbacks: 4,
  timeoutMs: 30000,
  fallbackOn: {
    rateLimit: true,
    serverError: true,
    timeout: true,
    quotaExceeded: true,
    networkError: true,
    authenticationError: false,
  },
  preferredOrder: [
    "cartesia",
    "fish-audio",
    "murf",
    "elevenlabs",
    "openai",
    "azure",
    "google",
    "edge-tts",
  ],
  sttOrder: ["elevenlabs", "fish-audio", "groq", "gemini"],
  providerOverrides: {
    tts: "auto",
    streaming: "auto",
    realtime: "auto",
    "voice-agent": "auto",
    stt: "auto",
  },
  turnDetection: {
    type: "server_vad",
    threshold: 0.5,
    prefixPaddingMs: 300,
    silenceDurationMs: 700,
  },
  gender: "female",
  speechLocale: "en-IN",
  liveCall: { ...DEFAULT_LIVE_CALL_CONFIG },
  excludedProviders: ["browser-speech-synthesis", "kokoro"],
  providerVoices: {
    "fish-audio": "",
    murf: "",
    elevenlabs: "21m00Tcm4TlvDq8ikWAM",
    openai: "nova",
    azure: "en-US-JennyNeural",
    google: "en-US-Standard-C",
    "edge-tts": "en-IN-NeerjaNeural",
  },
  providerModels: {
    cartesia: "sonic-3.6",
    "fish-audio": "s2.1-pro-free",
    murf: "GEN2",
    elevenlabs: "eleven_flash_v2_5",
    openai: "tts-1",
    azure: "neural",
    google: "standard",
    "edge-tts": "edge",
  },
};

export class VoiceProviderError extends Error {
  readonly provider: VoiceProviderName | "server" | "none";
  readonly statusCode?: number;
  readonly retryable: boolean;
  readonly rateLimited: boolean;
  readonly quotaExceeded: boolean;
  readonly traceId?: string;

  constructor(
    message: string,
    opts: {
      provider: VoiceProviderName | "server" | "none";
      statusCode?: number;
      retryable?: boolean;
      rateLimited?: boolean;
      quotaExceeded?: boolean;
      traceId?: string;
    },
  ) {
    super(message);
    this.name = "VoiceProviderError";
    this.provider = opts.provider;
    this.statusCode = opts.statusCode;
    this.retryable = opts.retryable ?? true;
    this.rateLimited = opts.rateLimited ?? false;
    this.quotaExceeded = opts.quotaExceeded ?? false;
    this.traceId = opts.traceId;
  }
}

export interface ClientVoiceProvider {
  readonly name: ClientVoiceProviderName;
  readonly priority: number;
  isAvailable: () => Promise<boolean>;
  speak: (
    text: string,
    opts?: {
      rate?: number;
      onEnd?: () => void;
      onError?: () => void;
      signal?: AbortSignal;
    },
  ) => Promise<boolean>;
  stop: () => void;
}
