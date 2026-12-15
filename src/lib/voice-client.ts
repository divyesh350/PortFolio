/**
 * @file voice-client.ts
 * @description Unified client wrapper for `/api/voice/*` with automatic client-side
 *              fallback to Kokoro WebWorker and Browser Web Speech Synthesis.
 */

"use client";

import type {
  FallbackConfig,
  RealtimeConnectionConfig,
  RealtimeTTSConnection,
  RealtimeTokenResponse,
  STTRequest,
  STTResponse,
  StreamingTTSChunk,
  TTSRequest,
  TTSResponse,
  VoiceAgentSession,
  VoiceHealthResponse,
  VoiceInfo,
  VoiceProviderName,
  VoiceUsageResponse,
} from "@/lib/voice-provider";
import { VoiceProviderError } from "@/lib/voice-provider";
import { BrowserSpeechProvider } from "@/lib/voice-providers/browser-speech-provider";
import { KokoroClientProvider } from "@/lib/voice-providers/kokoro-client-provider";

const kokoroProvider = new KokoroClientProvider();
const browserSpeechProvider = new BrowserSpeechProvider();

function decodeBase64Bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export const voiceClient = {
  async synthesize(request: TTSRequest): Promise<TTSResponse> {
    const res = await fetch("/api/voice/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: request.text,
        voiceId: request.voiceId,
        model: request.model,
        format: request.format ?? "mp3",
        speed: request.speed ?? 1.0,
        latency: request.latency ?? "normal",
        provider: request.provider,
        useCase: request.useCase ?? "tts",
        isLiveCall: request.isLiveCall ?? false,
        responseType: "binary",
      }),
      signal: request.signal,
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new VoiceProviderError(
        detail || `Voice synthesis failed (${res.status})`,
        {
          provider: "server",
          statusCode: res.status,
          rateLimited: res.status === 429,
          quotaExceeded: res.status === 402,
          retryable:
            res.status >= 500 || res.status === 429 || res.status === 402,
        },
      );
    }

    const buf = await res.arrayBuffer();
    const provider = (res.headers.get("x-voice-provider") ||
      "edge-tts") as VoiceProviderName;
    const model = res.headers.get("x-voice-model") || "default";
    const engine = res.headers.get("x-voice-engine") || "";
    const voiceId = engine.includes(":")
      ? engine.split(":").slice(1).join(":")
      : request.voiceId || "default";

    return {
      audio: new Uint8Array(buf),
      provider,
      model,
      voiceId,
      latencyMs: Number(res.headers.get("x-voice-latency-ms") || 0),
      contentType: res.headers.get("content-type") || "audio/mpeg",
      fallbackCount: Number(res.headers.get("x-voice-fallback-count") || 0),
      cached: res.headers.get("x-voice-cached") === "1",
      traceId: res.headers.get("x-voice-trace-id") || undefined,
    };
  },

  async *stream(request: TTSRequest): AsyncGenerator<StreamingTTSChunk> {
    const res = await fetch("/api/voice/stream?mode=sse", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: request.text,
        voiceId: request.voiceId,
        model: request.model,
        format: request.format ?? "mp3",
        speed: request.speed ?? 1.0,
        latency: request.latency ?? "balanced",
        provider: request.provider,
        useCase: "streaming",
        isLiveCall: request.isLiveCall ?? false,
      }),
      signal: request.signal,
    });

    if (!res.ok || !res.body) {
      throw new VoiceProviderError(`Voice stream failed (${res.status})`, {
        provider: "server",
        statusCode: res.status,
      });
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n\n");
      buffer = lines.pop() ?? "";
      for (const block of lines) {
        const line = block.split("\n").find((l) => l.startsWith("data: "));
        if (!line) continue;
        try {
          const parsed = JSON.parse(line.slice(6)) as {
            type: "meta" | "audio" | "done" | "error";
            provider?: VoiceProviderName;
            fallbackCount?: number;
            chunkBase64?: string;
            detail?: string;
          };
          yield {
            type: parsed.type,
            provider: parsed.provider,
            fallbackCount: parsed.fallbackCount,
            chunk: parsed.chunkBase64
              ? decodeBase64Bytes(parsed.chunkBase64)
              : undefined,
            detail: parsed.detail,
          };
        } catch {
          // ignore malformed SSE frame
        }
      }
    }
  },

  async getRealtimeToken(
    config?: RealtimeConnectionConfig,
  ): Promise<RealtimeTokenResponse> {
    const params = new URLSearchParams();
    if (config?.provider && config.provider !== "auto") {
      params.set("provider", config.provider);
    }
    if (config?.agentId) {
      params.set("agentId", config.agentId);
    }
    const qs = params.toString() ? `?${params.toString()}` : "";
    const res = await fetch(`/api/voice/realtime/token${qs}`, {
      cache: "no-store",
    });
    if (!res.ok) {
      throw new VoiceProviderError(`Realtime token failed (${res.status})`, {
        provider: "server",
        statusCode: res.status,
      });
    }
    return (await res.json()) as RealtimeTokenResponse;
  },

  async createRealtime(
    config?: RealtimeConnectionConfig,
  ): Promise<RealtimeTTSConnection> {
    const tok = await this.getRealtimeToken(config).catch(() => ({
      provider: "edge-tts",
      mode: "unified-hybrid-ws",
      websocketUrl: "/api/voice/realtime/ws",
      token: "",
      expiresAt: "",
    }));

    const wsUrl = tok.websocketUrl.startsWith("ws")
      ? tok.websocketUrl
      : `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}${tok.websocketUrl}`;

    const ws = new WebSocket(wsUrl);
    const audioListeners: Array<(chunk: Uint8Array, provider: string) => void> =
      [];
    const transcriptListeners: Array<(text: string, isFinal: boolean) => void> =
      [];
    const errorListeners: Array<(detail: string) => void> = [];

    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("Voice realtime WebSocket failed"));
    });

    if (tok.mode === "eleven-convai" && config?.systemPrompt) {
      ws.send(
        JSON.stringify({
          type: "conversation_initiation_client_data",
          conversation_config_override: {
            agent: {
              prompt: { prompt: config.systemPrompt },
              language: config.language || "en",
            },
          },
        }),
      );
    }

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type?: string;
          chunkBase64?: string;
          provider?: string;
          detail?: string;
          audio_event?: { audio_base_64?: string };
          user_transcription_event?: { user_transcript?: string };
          agent_response_event?: { agent_response?: string };
        };
        if (msg.type === "audio" && msg.chunkBase64) {
          const bytes = decodeBase64Bytes(msg.chunkBase64);
          for (const cb of audioListeners) {
            cb(bytes, msg.provider || tok.provider);
          }
        } else if (msg.type === "audio" && msg.audio_event?.audio_base_64) {
          const bytes = decodeBase64Bytes(msg.audio_event.audio_base_64);
          for (const cb of audioListeners) {
            cb(bytes, "elevenlabs");
          }
        } else if (msg.user_transcription_event?.user_transcript) {
          for (const cb of transcriptListeners) {
            cb(msg.user_transcription_event.user_transcript, true);
          }
        } else if (msg.agent_response_event?.agent_response) {
          for (const cb of transcriptListeners) {
            cb(msg.agent_response_event.agent_response, true);
          }
        } else if (msg.type === "error" && msg.detail) {
          for (const cb of errorListeners) {
            cb(msg.detail);
          }
        }
      } catch {
        // ignore malformed frames
      }
    };

    return {
      provider: tok.provider,
      mode: tok.mode,
      sendText(text, opts) {
        if (tok.mode === "eleven-convai") {
          ws.send(JSON.stringify({ type: "user_message", text }));
          return;
        }
        ws.send(JSON.stringify({ type: "text", text, ...opts }));
      },
      sendAudioChunk(base64Pcm) {
        if (tok.mode === "eleven-convai") {
          ws.send(JSON.stringify({ user_audio_chunk: base64Pcm }));
          return;
        }
        ws.send(JSON.stringify({ type: "audio", chunkBase64: base64Pcm }));
      },
      sendFlush() {
        ws.send(JSON.stringify({ type: "flush" }));
      },
      interrupt() {
        if (tok.mode === "eleven-convai") {
          ws.send(JSON.stringify({ type: "user_activity" }));
        }
      },
      close() {
        ws.close();
      },
      onAudioChunk(cb) {
        audioListeners.push(cb);
      },
      onTranscript(cb) {
        transcriptListeners.push(cb);
      },
      onError(cb) {
        errorListeners.push(cb);
      },
    };
  },

  async transcribe(request: STTRequest): Promise<STTResponse> {
    const form = new FormData();
    form.append("file", request.file, request.filename || "voice.webm");
    if (request.provider) form.append("provider", request.provider);
    if (request.language) form.append("language", request.language);
    if (request.diarize) form.append("diarize", "true");

    const res = await fetch("/api/voice/transcribe", {
      method: "POST",
      body: form,
    });
    if (!res.ok) {
      throw new VoiceProviderError(`Transcription failed (${res.status})`, {
        provider: "server",
        statusCode: res.status,
      });
    }
    return (await res.json()) as STTResponse;
  },

  async getRealtimeSttToken(): Promise<{
    provider: string;
    model: string;
    token: string;
    websocketUrl: string;
  }> {
    const res = await fetch("/api/voice/transcribe/token", {
      cache: "no-store",
    });
    if (!res.ok) {
      return {
        provider: "browser-speech-recognition",
        model: "web-speech-api",
        token: "",
        websocketUrl: "",
      };
    }
    return (await res.json()) as {
      provider: string;
      model: string;
      token: string;
      websocketUrl: string;
    };
  },

  async executeLiveTool(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const res = await fetch("/api/voice/live-tool", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, arguments: args }),
    });
    if (!res.ok) {
      return { ok: false, error: `Tool execution failed (${res.status})` };
    }
    return (await res.json()) as Record<string, unknown>;
  },

  async getFallbackConfig(): Promise<FallbackConfig | null> {
    const res = await fetch("/api/voice/fallback-config", {
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as FallbackConfig;
  },

  async updateFallbackConfig(
    config: Partial<FallbackConfig>,
  ): Promise<FallbackConfig | null> {
    const res = await fetch("/api/voice/fallback-config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(config),
    });
    if (!res.ok) return null;
    return (await res.json()) as FallbackConfig;
  },

  async speakClientFallback(
    text: string,
    opts?: {
      preferKokoro?: boolean;
      rate?: number;
      onEnd?: () => void;
      onError?: () => void;
      signal?: AbortSignal;
    },
  ): Promise<VoiceProviderName | null> {
    if (opts?.preferKokoro && (await kokoroProvider.isAvailable())) {
      const ok = await kokoroProvider.speak(text, opts);
      if (ok) return "kokoro";
    }
    if (await browserSpeechProvider.isAvailable()) {
      const ok = await browserSpeechProvider.speak(text, opts);
      if (ok) return "browser-speech-synthesis";
    }
    return null;
  },

  stopClientFallback(): void {
    kokoroProvider.stop();
    browserSpeechProvider.stop();
  },

  async autoDiscoverAgents(
    provider?: VoiceProviderName,
    forceRefresh = true,
  ): Promise<{
    results: Record<
      string,
      {
        ok: boolean;
        provider: string;
        agentId?: string;
        secretKey?: string;
        action?: string;
        detail?: string;
      }
    >;
  }> {
    const res = await fetch("/api/voice/agents/auto-discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: provider ?? null, forceRefresh }),
    });
    if (!res.ok) {
      return { results: {} };
    }
    return (await res.json()) as {
      results: Record<
        string,
        {
          ok: boolean;
          provider: string;
          agentId?: string;
          secretKey?: string;
          action?: string;
          detail?: string;
        }
      >;
    };
  },

  async createRecruiterSession(
    username = "divyesh",
    provider?: string,
  ): Promise<VoiceAgentSession> {
    const res = await fetch("/api/recruiter/voice-session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, provider }),
    });
    if (!res.ok) {
      throw new Error(`Recruiter voice session failed (${res.status})`);
    }
    return (await res.json()) as VoiceAgentSession;
  },

  async listVoices(provider?: VoiceProviderName): Promise<VoiceInfo[]> {
    const qs = provider ? `?provider=${encodeURIComponent(provider)}` : "";
    const res = await fetch(`/api/voice/voices${qs}`, { cache: "no-store" });
    if (!res.ok) return [];
    const data = (await res.json()) as { voices?: VoiceInfo[] };
    return data.voices ?? [];
  },

  async getHealth(): Promise<VoiceHealthResponse | null> {
    const res = await fetch("/api/voice/health", { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as VoiceHealthResponse;
  },

  async getUsage(): Promise<VoiceUsageResponse | null> {
    const res = await fetch("/api/voice/usage", { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as VoiceUsageResponse;
  },
};
