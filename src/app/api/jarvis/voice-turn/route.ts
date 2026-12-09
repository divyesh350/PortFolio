/**
 * @file route.ts
 * @description Admin-only serverless live voice turn endpoint.
 *              Supports dual-track STT: Web Speech fast JSON intake (`sttSource: "webspeech"`,
 *              0ms STT, optional `[ASR alternatives]` phonetic hint) and automatic Groq Whisper
 *              audio rescue (`whisper-large-v3-turbo` with domain prompt), reuses the single
 *              Singapore Redis MGET hot context across STT/LLM/TTS, keeps DB persistence off the
 *              critical path in `after()` (flushing early only when reply exceeds 1,200 chars),
 *              and streams Murf Falcon 2.1 `audio/mpeg` or falls back to Edge MP3.
 *
 * @responsibilities
 * - Verify admin JWT session via requireAdminSession().
 * - Handle replay JSON (`messageId` / `replayText`), Web Speech fast-path JSON (`transcript`,
 *   `alternatives`, `confidence`, `sttSource`, `vadMs`), and Groq Whisper FormData audio rescue.
 * - Hydrate `hotContext` once via `loadJarvisTurnHotContext()` and share it across Whisper,
 *   `handleTestChatSubmission(..., { voiceMode: true, deferPersistence: true })`, and Murf TTS.
 * - Defer message inserts, fact extraction, rolling summary refresh, Murf usage increments,
 *   and LlmUsageLog persistence to Next.js `after()` (unless `X-Jarvis-Reply-Truncated: 1`).
 * - Pipe `audio/mpeg` bytes with `Server-Timing` and `X-Jarvis-Assistant-Reply` (up to 1,200 chars).
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse, after
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/chat-service.ts: handleTestChatSubmission, getChatMessageById, runDeferredFactExtraction
 * - src/server/jarvis/hot-cache.ts: loadJarvisTurnHotContext, type HotJarvisTurnContext
 * - src/server/jarvis/usage-log.ts: runWithUsageCollector
 * - src/server/jarvis/voice-turn-guards.ts: buildAsrAlternativesHint, VOICE_REPLY_HEADER_MAX_CHARS
 * - src/server/jarvis/voice-service.ts: transcribeAudioWithTiming, synthesizeSelectedLiveAudio
 * - src/server/jarvis/voice-timing.ts: formatServerTimingHeader, parseOptionalTimingMs
 *
 * @usedBy
 * - src/hooks/use-live-voice-call.ts
 * - src/components/admin/jarvis/voice-orb.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { after, NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import { parseJsonBody } from "@/server/http/api-route";
import {
  getChatMessageById,
  handleTestChatSubmission,
  runDeferredFactExtraction,
} from "@/server/jarvis/chat-service";
import { buildReadToolSummaryExcerpt } from "@/server/jarvis/graph/tool-result-digest";
import { refreshRollingSummaryInAfter } from "@/server/jarvis/graph/rolling-summary";
import { detectAndPersistPersonaRule } from "@/server/jarvis/rag/rule-detector";
import { runCommuteInterviewVoiceTurn } from "@/server/jarvis/voice/interview-service";
import {
  type HotJarvisTurnContext,
  loadJarvisTurnHotContext,
} from "@/server/jarvis/hot-cache";
import { runWithUsageCollector } from "@/server/jarvis/usage-log";
import { toUserFacingError } from "@/server/jarvis/user-facing-error";
import { recordTurnFailure } from "@/server/jarvis/training/failures-service";
import {
  buildAsrAlternativesHint,
  isLiveCallSpeechDurationSufficient,
  MIN_LIVE_CALL_SPEECH_MS,
  VOICE_REPLY_HEADER_MAX_CHARS,
} from "@/server/jarvis/voice-turn-guards";
import {
  synthesizeSelectedLiveAudio,
  transcribeAudioWithTiming,
} from "@/server/jarvis/voice-service";
import {
  formatServerTimingHeader,
  type LiveCallServerTimingEntry,
  parseOptionalTimingMs,
} from "@/server/jarvis/voice-timing";

function parseSpeechMsField(
  raw: FormDataEntryValue | null,
): number | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export const maxDuration = 60;

function formatTranscriptHeader(
  text: string,
  maxChars = 300,
): { encoded: string; truncated: boolean } {
  const clean = text.replace(/\s+/g, " ").trim();
  const truncated = clean.length > maxChars;
  const capped = truncated ? `${clean.slice(0, maxChars - 3)}...` : clean;
  return {
    encoded: encodeURIComponent(capped),
    truncated,
  };
}

interface VoiceTurnPipelineInput {
  transcript: string;
  sttSource: "webspeech" | "groq-whisper";
  sttMs: number;
  vadMs?: number;
  asrAlternativesHint?: string;
  interviewMode?: boolean;
  jobId?: string | null;
  hotContext: HotJarvisTurnContext;
  requestStartAt: number;
  setDeferredWork: (fn: () => Promise<void>) => void;
}

async function executeVoiceTurnPipeline({
  transcript,
  sttSource,
  sttMs,
  vadMs,
  asrAlternativesHint,
  interviewMode,
  jobId,
  hotContext,
  requestStartAt,
  setDeferredWork,
}: VoiceTurnPipelineInput): Promise<Response> {
  const assistantMessageId = crypto.randomUUID();
  const llmStartAt = performance.now();
  let firstTokenAt: number | null = null;

  const chatResult = interviewMode
    ? await (async () => {
        const interviewRes = await runCommuteInterviewVoiceTurn(transcript, {
          hotContext,
          jobId,
          assistantMessageId,
        });
        return {
          reply: interviewRes.reply,
          provider: interviewRes.provider,
          model: interviewRes.model,
          assistantMessageId,
          latencyMs: Math.round(performance.now() - llmStartAt),
          retrievedMemories: [] as never[],
          mutatedDomains: [] as never[],
          createdProposals: [] as never[],
          pendingProposals: undefined,
          executedTools: [] as never[],
          routeTrace: undefined,
          persistTurnFn: async () => interviewRes.persistTurnFn(),
        };
      })()
    : await handleTestChatSubmission(transcript, {
        voiceMode: true,
        channel: "voice",
        skipFactExtraction: true,
        hotContext,
        asrAlternativesHint,
        assistantMessageId,
        deferPersistence: true,
        streamHooks: {
          onToken: (delta) => {
            if (firstTokenAt === null && delta.trim().length > 0) {
              firstTokenAt = performance.now();
            }
          },
        },
      }).catch(async (err) => {
        const safeErr = toUserFacingError({
          err,
          mutated: false,
          retryPrompt: transcript,
          channel: "voice",
        });
        await recordTurnFailure({
          channel: "voice",
          userInput: transcript,
          assistantReply: safeErr.text,
          errorKind: safeErr.errorKind,
          errorMessage: err instanceof Error ? err.message : String(err),
          voiceTranscriptMeta: {
            sttSource,
            sttMs,
            vadMs: vadMs ?? null,
            asrAlternativesHint: asrAlternativesHint ?? null,
          },
        });
        throw err;
      });

  const llmEndAt = performance.now();
  const isSystemIntercept = chatResult.provider === "system";
  const llmTotalMs = isSystemIntercept
    ? 0
    : Math.max(0, Math.round(llmEndAt - llmStartAt));
  const llmTtftMs = isSystemIntercept
    ? 0
    : firstTokenAt !== null
      ? Math.max(0, Math.round(firstTokenAt - llmStartAt))
      : llmTotalMs;

  const audioResult = await synthesizeSelectedLiveAudio(chatResult.reply, {
    channel: "live",
    hotContext,
  });

  const llmDesc = isSystemIntercept
    ? "intercept"
    : `${chatResult.provider}/${chatResult.model}`;
  const serverTimingEntries: LiveCallServerTimingEntry[] = [
    ...(vadMs !== undefined ? [{ name: "vad_ms", dur: vadMs }] : []),
    { name: "stt_ms", dur: sttMs, desc: sttSource },
    { name: "llm_ttft_ms", dur: llmTtftMs, desc: llmDesc },
    { name: "llm_total_ms", dur: llmTotalMs, desc: llmDesc },
    {
      name: "tts_ttfb_ms",
      dur: audioResult.ttfbMs,
      desc: audioResult.provider,
    },
  ];
  const serverTimingHeader = formatServerTimingHeader(serverTimingEntries);
  const serverTotalMs = Math.max(
    0,
    Math.round(performance.now() - requestStartAt),
  );

  console.info("[JARVIS VoiceTurn Timing]", {
    stt_source: sttSource,
    cache_status: hotContext.cacheStatus,
    vad_ms: vadMs ?? null,
    stt_ms: sttMs,
    llm_ttft_ms: llmTtftMs,
    llm_total_ms: llmTotalMs,
    llm_graph_ms: chatResult.latencyMs,
    tts_ttfb_ms: audioResult.ttfbMs,
    tts_provider: audioResult.provider,
    llm_provider: chatResult.provider,
    llm_model: chatResult.model,
    route:
      chatResult.routeTrace?.entry ??
      (isSystemIntercept ? "intercept" : "manual"),
    server_total_ms: serverTotalMs,
  });

  const userTranscriptHeader = formatTranscriptHeader(transcript);
  const assistantReplyHeader = formatTranscriptHeader(
    chatResult.reply,
    VOICE_REPLY_HEADER_MAX_CHARS,
  );
  const isReplyTruncated = assistantReplyHeader.truncated;

  const persistWithTtsMeta = async () => {
    await chatResult.persistTurnFn?.({
      tts: {
        provider: audioResult.provider,
        voiceId: audioResult.voiceId,
      },
    });
  };

  if (isReplyTruncated && chatResult.persistTurnFn) {
    // Ensure the full persisted message is queryable before returning X-Jarvis-Reply-Truncated: 1.
    await persistWithTtsMeta().catch(() => {});
  }

  setDeferredWork(async () => {
    const resolvedKeys = {
      groq: hotContext.providerKeys.groq,
      gemini: hotContext.providerKeys.gemini,
      mistral: hotContext.providerKeys.mistral,
      openrouter: hotContext.providerKeys.openrouter,
    };
    const tasks: Promise<unknown>[] = [
      runDeferredFactExtraction(
        transcript,
        chatResult.reply,
        chatResult.retrievedMemories,
      ),
      detectAndPersistPersonaRule(transcript, chatResult.reply, {
        sourceMessageId: chatResult.assistantMessageId,
        resolvedKeys,
      }),
      refreshRollingSummaryInAfter(transcript, chatResult.reply, {
        resolvedKeys,
        readToolExcerpt: buildReadToolSummaryExcerpt(
          chatResult.executedTools ?? [],
        ),
      }),
    ];
    if (!isReplyTruncated && chatResult.persistTurnFn) {
      tasks.unshift(persistWithTtsMeta());
    }
    await Promise.allSettled(tasks);
  });

  const hasCreatedProposals = (chatResult.createdProposals?.length ?? 0) > 0;
  const executedProposalTool = (chatResult.executedTools ?? []).some(
    (t) => t.name === "executeProposal",
  );
  const proposalsChanged =
    hasCreatedProposals ||
    chatResult.pendingProposals !== undefined ||
    executedProposalTool;

  const compactVoiceSteps = (chatResult.routeTrace?.agents ?? [])
    .slice(0, 6)
    .map((ag, idx) => ({
      stepId: `vstep_${idx + 1}`,
      phase: "thinking",
      title: `${ag.agent.replace(/Agent$/, "")} (${ag.model})`,
      status: ag.ok ? "ok" : "warning",
      latencyMs: ag.latencyMs,
    }));

  const headers = new Headers({
    "Cache-Control": "no-store",
    "Content-Type": "audio/mpeg",
    "X-Jarvis-Stt-Source": sttSource,
    "X-Jarvis-User-Transcript": userTranscriptHeader.encoded,
    "X-Jarvis-Assistant-Reply": assistantReplyHeader.encoded,
    "X-Jarvis-Reply-Truncated": isReplyTruncated ? "1" : "0",
    "X-Jarvis-Assistant-Message-Id": chatResult.assistantMessageId,
    "X-Jarvis-Mutated-Domains": JSON.stringify(chatResult.mutatedDomains ?? []),
    "X-Jarvis-Has-Proposals": String(hasCreatedProposals),
    "X-Jarvis-Proposals-Changed": String(proposalsChanged),
    "X-Jarvis-Execution-Steps": encodeURIComponent(
      JSON.stringify(compactVoiceSteps),
    ),
    ...(hasCreatedProposals && chatResult.createdProposals?.[0]
      ? {
          "X-Jarvis-Created-Proposal": encodeURIComponent(
            JSON.stringify(chatResult.createdProposals[0]),
          ),
        }
      : {}),
    "X-Jarvis-Voice-Provider": audioResult.provider,
    "X-Jarvis-Voice-Id": audioResult.voiceId,
    "X-Jarvis-Audio-Format": audioResult.format,
    ...(serverTimingHeader ? { "Server-Timing": serverTimingHeader } : {}),
  });

  if ("stream" in audioResult) {
    return new Response(audioResult.stream, { status: 200, headers });
  }

  return new Response(new Uint8Array(audioResult.buffer), {
    status: 200,
    headers,
  });
}

const VOICE_MAX_AUDIO_BYTES = 25 * 1024 * 1024;

const voiceJsonPayloadSchema = z.object({
  messageId: z.string().trim().max(128).optional(),
  replayText: z.string().max(4000).optional(),
  transcript: z.string().max(4000).optional(),
  alternatives: z.array(z.string().max(500)).max(10).optional(),
  confidence: z.number().finite().min(0).max(1).optional(),
  sttSource: z.string().trim().max(64).optional(),
  vadMs: z.number().finite().min(0).max(300_000).optional(),
  interviewMode: z.boolean().optional(),
  jobId: z.string().trim().max(128).nullable().optional(),
});

export async function POST(req: NextRequest) {
  const requestStartAt = performance.now();

  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const usagePromises: Promise<void>[] = [];
  let deferredWork: (() => Promise<void>) | null = null;
  const setDeferredWork = (fn: () => Promise<void>) => {
    deferredWork = fn;
  };

  after(async () => {
    const tasks: Promise<unknown>[] = [...usagePromises];
    if (deferredWork) {
      tasks.push(deferredWork());
    }
    await Promise.allSettled(tasks);
  });

  const contentType = req.headers.get("content-type") || "";

  if (contentType.includes("application/json")) {
    const parsedJson = await parseJsonBody(
      req,
      voiceJsonPayloadSchema,
      64 * 1024,
    );
    if (!parsedJson.ok) return parsedJson.response;
    const body = parsedJson.data;
    try {
      // Web Speech fast path (0ms STT, zero audio upload)
      if (
        body.sttSource === "webspeech" ||
        typeof body.transcript === "string"
      ) {
        const cleanTranscript = body.transcript?.replace(/\s+/g, " ").trim();
        if (!cleanTranscript) {
          return NextResponse.json(
            { error: "No clear speech detected. Please try again." },
            { status: 400 },
          );
        }

        const vadMs =
          typeof body.vadMs === "number" &&
          Number.isFinite(body.vadMs) &&
          body.vadMs >= 0
            ? Math.round(body.vadMs)
            : undefined;
        const alternatives = Array.isArray(body.alternatives)
          ? body.alternatives.filter(
              (a): a is string => typeof a === "string" && a.trim().length > 0,
            )
          : undefined;
        const asrAlternativesHint = buildAsrAlternativesHint(
          cleanTranscript,
          alternatives,
          body.confidence,
        );

        return await runWithUsageCollector(usagePromises, async () => {
          const hotContext = await loadJarvisTurnHotContext();
          return executeVoiceTurnPipeline({
            transcript: cleanTranscript,
            sttSource: "webspeech",
            sttMs: 0,
            vadMs,
            asrAlternativesHint,
            interviewMode: body.interviewMode === true,
            jobId: typeof body.jobId === "string" ? body.jobId : null,
            hotContext,
            requestStartAt,
            setDeferredWork,
          });
        });
      }

      // Replay path using persisted messageId or inline replayText
      let replayText = body.replayText?.trim() || "";
      if (!replayText && body.messageId?.trim()) {
        const msg = await getChatMessageById(body.messageId.trim());
        replayText = msg?.content?.trim() || "";
      }

      if (!replayText) {
        return NextResponse.json(
          { error: "messageId or replayText is required." },
          { status: 400 },
        );
      }

      return await runWithUsageCollector(usagePromises, async () => {
        const hotContext = await loadJarvisTurnHotContext();
        const audioResult = await synthesizeSelectedLiveAudio(replayText, {
          channel: "live",
          hotContext,
        });
        const serverTimingHeader = formatServerTimingHeader([
          {
            name: "tts_ttfb_ms",
            dur: audioResult.ttfbMs,
            desc: audioResult.provider,
          },
        ]);
        const headers = new Headers({
          "Cache-Control": "no-store",
          "Content-Type": "audio/mpeg",
          "X-Jarvis-Audio-Format": audioResult.format,
          "X-Jarvis-Voice-Provider": audioResult.provider,
          ...(body.messageId?.trim()
            ? { "X-Jarvis-Assistant-Message-Id": body.messageId.trim() }
            : {}),
          "X-Jarvis-Mutated-Domains": "[]",
          "X-Jarvis-Has-Proposals": "false",
          "X-Jarvis-Proposals-Changed": "false",
          ...(serverTimingHeader
            ? { "Server-Timing": serverTimingHeader }
            : {}),
        });

        if ("stream" in audioResult) {
          return new Response(audioResult.stream, { status: 200, headers });
        }

        return new Response(new Uint8Array(audioResult.buffer), {
          status: 200,
          headers,
        });
      });
    } catch (err) {
      const safeErr = toUserFacingError({
        err,
        mutated: false,
        channel: "voice",
      });
      return NextResponse.json(
        {
          error: safeErr.text,
          refId: safeErr.refId,
        },
        { status: 500 },
      );
    }
  }

  try {
    const formData = await req.formData();
    const audioFile = formData.get("audio");

    if (!(audioFile instanceof Blob) || audioFile.size === 0) {
      return NextResponse.json(
        { error: "Audio recording is required." },
        { status: 400 },
      );
    }

    if (audioFile.size > VOICE_MAX_AUDIO_BYTES) {
      return NextResponse.json(
        { error: "Audio recording exceeds 25 MB limit." },
        { status: 413 },
      );
    }

    const arrayBuffer = await audioFile.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const filename =
      "name" in audioFile && typeof audioFile.name === "string"
        ? audioFile.name
        : "voice-turn.webm";
    const mimeType = audioFile.type || "audio/webm";
    const speechMs = parseSpeechMsField(formData.get("speechMs"));
    const manualSend = formData.get("manualSend") === "true";
    const interviewMode = formData.get("interviewMode") === "true";
    const jobIdRaw = formData.get("jobId");
    const jobId =
      typeof jobIdRaw === "string" && jobIdRaw.trim() ? jobIdRaw.trim() : null;
    const vadMs = parseOptionalTimingMs(formData.get("vadMs"));

    if (
      !isLiveCallSpeechDurationSufficient(speechMs, {
        manualSend,
      })
    ) {
      return NextResponse.json(
        {
          error: `No clear speech detected. Speak for at least ${MIN_LIVE_CALL_SPEECH_MS}ms and try again.`,
        },
        { status: 400 },
      );
    }

    return await runWithUsageCollector(usagePromises, async () => {
      const hotContext = await loadJarvisTurnHotContext();
      const { text: transcript, sttMs } = await transcribeAudioWithTiming(
        buffer,
        filename,
        mimeType,
        {
          apiKey: hotContext.providerKeys.groq,
        },
      );
      if (!transcript) {
        const emptyTimingHeader = formatServerTimingHeader([
          ...(vadMs !== undefined ? [{ name: "vad_ms", dur: vadMs }] : []),
          { name: "stt_ms", dur: sttMs, desc: "groq-whisper" },
        ]);
        return NextResponse.json(
          { error: "No clear speech detected. Please try again." },
          {
            status: 400,
            headers: emptyTimingHeader
              ? { "Server-Timing": emptyTimingHeader }
              : undefined,
          },
        );
      }

      return executeVoiceTurnPipeline({
        transcript,
        sttSource: "groq-whisper",
        sttMs,
        vadMs,
        interviewMode,
        jobId,
        hotContext,
        requestStartAt,
        setDeferredWork,
      });
    });
  } catch (err) {
    console.error("[JARVIS VoiceTurn] Failed:", err);
    const safeErr = toUserFacingError({
      err,
      mutated: false,
      channel: "voice",
    });
    await recordTurnFailure({
      channel: "voice",
      userInput: "[audio voice turn failed during transcription/synthesis]",
      assistantReply: safeErr.text,
      errorKind: safeErr.errorKind,
      errorMessage: err instanceof Error ? err.message : String(err),
      voiceTranscriptMeta: { stage: "multipart_voice_turn" },
    });
    return NextResponse.json(
      {
        error: safeErr.text,
        refId: safeErr.refId,
      },
      { status: 500 },
    );
  }
}
