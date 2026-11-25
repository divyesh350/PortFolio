/**
 * @file voice-service.ts
 * @description Voice processing service for JARVIS.
 *              Transcribes voice notes via Groq Whisper (whisper-large-v3-turbo)
 *              and synthesizes natural voice replies via Microsoft Edge-TTS.
 *
 * @responsibilities
 * - Transcribe inbound voice note audio buffers using Groq Whisper.
 * - Clean and cap outbound spoken text to guarantee serverless completion.
 * - Synthesize outbound audio using Edge-TTS (ChristopherNeural).
 *
 * @dependencies
 * - msedge-tts: Microsoft Edge speech synthesis
 *
 * @usedBy
 * - src/app/api/telegram/webhook/route.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { resolveProviderKey } from "./provider-secret-service";
import { recordApiUsage } from "./usage-log";

/**
 * Truncates and cleans response text for natural, rapid spoken voice note replies.
 * Strips markdown and caps length at ~350 chars to finish safely within serverless timeouts.
 */
export function sanitizeForSpeech(fullText: string, maxChars = 350): string {
  if (!fullText) return "";

  // Strip code blocks, markdown symbols, links, and bold markers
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

/**
 * Transcribes audio using Groq Whisper Large v3 Turbo.
 */
export async function transcribeAudio(
  audioBuffer: Buffer,
  filename = "voice_note.oga",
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
  // Node native Blob
  const blob = new Blob([new Uint8Array(audioBuffer)], { type: "audio/ogg" });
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
    "en-US-ChristopherNeural",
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
        model: "en-US-ChristopherNeural",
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
        model: "en-US-ChristopherNeural",
        latencyMs: Math.round(performance.now() - startTime),
        statusCode: 200,
      });
      resolve(Buffer.concat(chunks));
    });
  });
}
