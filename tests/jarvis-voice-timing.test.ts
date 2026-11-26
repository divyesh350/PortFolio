/**
 * @file jarvis-voice-timing.test.ts
 * @description Database-free unit tests for Live Call `Server-Timing` header
 *              formatting/parsing, end-to-end waterfall breakdown, and STT/TTS
 *              first-byte timing instrumentation.
 *
 * @author Divyesh
 * @created 2026-11-26
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatServerTimingHeader,
  parseOptionalTimingMs,
  parseServerTimingHeader,
  summarizeLiveCallTurnTimings,
} from "@/server/jarvis/voice-timing";
import {
  GROQ_WHISPER_DOMAIN_PROMPT,
  synthesizeSelectedLiveAudio,
  transcribeAudioWithTiming,
} from "@/server/jarvis/voice-service";
import { DEFAULT_JARVIS_SETTINGS } from "@/server/jarvis/voice-settings-repository";
import { handleTestChatSubmission } from "@/server/jarvis/chat-service";

describe("Live Call Server-Timing formatting & parsing", () => {
  it("formats and round-trips Server-Timing entries with quoted descriptions", () => {
    const header = formatServerTimingHeader([
      { name: "vad_ms", dur: 472.6 },
      { name: "stt_ms", dur: 318.2, desc: "groq-whisper" },
      { name: "llm_ttft_ms", dur: 410, desc: 'gemini/gemini-4-hydrogen";bad' },
      { name: "llm_total_ms", dur: 980, desc: "gemini/gemini-4-hydrogen" },
      { name: "tts_ttfb_ms", dur: 295, desc: "murf" },
    ]);

    assert.equal(
      header,
      'vad_ms;dur=473, stt_ms;dur=318;desc="groq-whisper", llm_ttft_ms;dur=410;desc="gemini/gemini-4-hydrogen bad", llm_total_ms;dur=980;desc="gemini/gemini-4-hydrogen", tts_ttfb_ms;dur=295;desc="murf"',
    );

    const parsed = parseServerTimingHeader(header);
    assert.equal(parsed.vad_ms?.dur, 473);
    assert.equal(parsed.stt_ms?.dur, 318);
    assert.equal(parsed.stt_ms?.desc, "groq-whisper");
    assert.equal(parsed.llm_ttft_ms?.dur, 410);
    assert.equal(parsed.llm_total_ms?.dur, 980);
    assert.equal(parsed.llm_total_ms?.desc, "gemini/gemini-4-hydrogen");
    assert.equal(parsed.tts_ttfb_ms?.dur, 295);
    assert.equal(parsed.tts_ttfb_ms?.desc, "murf");
  });

  it("validates optional client timing fields safely", () => {
    assert.equal(parseOptionalTimingMs("485.4"), 485);
    assert.equal(parseOptionalTimingMs("0"), 0);
    assert.equal(parseOptionalTimingMs("-12"), undefined);
    assert.equal(parseOptionalTimingMs("NaN"), undefined);
    assert.equal(parseOptionalTimingMs(null), undefined);
  });

  it("identifies the single dominant waterfall bar eating the turn latency", () => {
    const summary = summarizeLiveCallTurnTimings(
      {
        vad_ms: 480,
        stt_ms: 280,
        llm_ttft_ms: 1450,
        llm_total_ms: 2400,
        tts_ttfb_ms: 310,
        client_play_ms: 45,
      },
      {
        httpTtfbMs: 3100,
        totalE2eMs: 3630,
        voiceProvider: "murf",
        llmModel: "gemini/gemini-4-hydrogen",
      },
    );

    assert.equal(summary.totalE2eMs, 3630);
    assert.equal(summary.netOverheadMs, 115);
    assert.deepEqual(summary.dominantBar, {
      name: "llm_total_ms",
      ms: 2400,
      pct: 66,
    });
    assert.equal(summary.percentages.llm_ttft_ms, 40);
    assert.match(
      summary.message,
      /top=llm_total_ms \(66%\).*vad_ms=480ms stt_ms=280ms llm_ttft_ms=1450ms llm_total_ms=2400ms tts_ttfb_ms=310ms client_play_ms=45ms/,
    );
  });
});

describe("Murf / Edge live audio first-byte timing", () => {
  it("measures true Murf first-byte ttfbMs while preserving streamed MP3 bytes", async () => {
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        await new Promise((r) => setTimeout(r, 25));
        controller.enqueue(new Uint8Array([10, 20]));
        await new Promise((r) => setTimeout(r, 15));
        controller.enqueue(new Uint8Array([30, 40]));
        controller.close();
      },
    });

    const fakePrisma = {
      jarvisSettings: {
        findUnique: async () => ({
          ...DEFAULT_JARVIS_SETTINGS,
          activeVoiceProvider: "murf" as const,
          activeVoiceId: "Gordon",
        }),
      },
      providerSecret: {
        findUnique: async () => null,
      },
    };

    const prevMurfKey = process.env.MURF_API_KEY;
    process.env.MURF_API_KEY = "murf_test_timing_key";
    try {
      const result = await synthesizeSelectedLiveAudio("Systems online.", {
        prisma: fakePrisma as never,
        isCoolingDownFn: async () => false,
        getMonthlyUsageFn: async () => 0,
        skipQuotaTracking: true,
        fetchImpl: (async () =>
          new Response(stream, {
            status: 200,
            headers: { "Content-Type": "audio/mpeg" },
          })) as typeof fetch,
      });

      assert.equal(result.provider, "murf");
      assert.ok(result.ttfbMs >= 15);
      assert.ok("stream" in result);

      const reader = result.stream.getReader();
      const chunks: number[] = [];
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) chunks.push(...value);
      }
      assert.deepEqual(chunks, [10, 20, 30, 40]);
    } finally {
      if (prevMurfKey === undefined) {
        delete process.env.MURF_API_KEY;
      } else {
        process.env.MURF_API_KEY = prevMurfKey;
      }
    }
  });

  it("falls back to Edge-TTS and reports Edge ttfbMs when Murf stream is empty", async () => {
    const emptyStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });

    const fakePrisma = {
      jarvisSettings: {
        findUnique: async () => ({
          ...DEFAULT_JARVIS_SETTINGS,
          activeVoiceProvider: "murf" as const,
          activeVoiceId: "Gordon",
        }),
      },
      providerSecret: {
        findUnique: async () => null,
      },
    };

    const prevMurfKey = process.env.MURF_API_KEY;
    process.env.MURF_API_KEY = "murf_test_timing_key";
    try {
      const result = await synthesizeSelectedLiveAudio("Fallback check.", {
        prisma: fakePrisma as never,
        isCoolingDownFn: async () => false,
        getMonthlyUsageFn: async () => 0,
        skipQuotaTracking: true,
        fetchImpl: (async () =>
          new Response(emptyStream, { status: 200 })) as typeof fetch,
        edgeSynthesizeFn: async () => {
          await new Promise((r) => setTimeout(r, 15));
          return Buffer.from("EDGE_OK");
        },
      });

      assert.equal(result.provider, "edge");
      assert.ok(result.ttfbMs >= 10);
      assert.ok("buffer" in result);
      assert.equal(result.buffer.toString(), "EDGE_OK");
    } finally {
      if (prevMurfKey === undefined) {
        delete process.env.MURF_API_KEY;
      } else {
        process.env.MURF_API_KEY = prevMurfKey;
      }
    }
  });
});

describe("Groq Whisper STT & LLM TTFT instrumentation", () => {
  it("measures Groq Whisper round-trip sttMs and attaches domain vocabulary prompt", async () => {
    const prevGroqKey = process.env.GROQ_API_KEY;
    process.env.GROQ_API_KEY = "groq_test_stt_key";
    let capturedPrompt = "";
    try {
      const res = await transcribeAudioWithTiming(
        Buffer.from("WEBM_BYTES"),
        "voice-turn.webm",
        "audio/webm",
        {
          prisma: {} as never,
          fetchImpl: (async (_url: unknown, init?: RequestInit) => {
            const fd = init?.body as FormData;
            capturedPrompt = String(fd.get("prompt") ?? "");
            await new Promise((r) => setTimeout(r, 20));
            return new Response(JSON.stringify({ text: "Check my habits" }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }) as typeof fetch,
        },
      );

      assert.equal(res.text, "Check my habits");
      assert.ok(res.sttMs >= 15);
      assert.equal(capturedPrompt, GROQ_WHISPER_DOMAIN_PROMPT);
      assert.ok(capturedPrompt.includes("Mezudion"));
      assert.ok(capturedPrompt.includes("Fresh Pallet"));
    } finally {
      if (prevGroqKey === undefined) {
        delete process.env.GROQ_API_KEY;
      } else {
        process.env.GROQ_API_KEY = prevGroqKey;
      }
    }
  });

  it("uses hotContext directly for Murf TTS without querying settings or Redis first", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.close();
      },
    });
    let failIfPrismaTouched = false;

    const result = await synthesizeSelectedLiveAudio("Hot cache direct TTS.", {
      hotContext: {
        persona: {
          id: "p1",
          version: 1,
          systemPrompt: "You are JARVIS.",
          changeSummary: "init",
          isActive: true,
          createdAt: new Date(),
        },
        compactProfile: {
          goals: [],
          habits: [],
          scheduleWindows: [],
          isEmpty: false,
          missingSlots: [],
          debtPaidPaise: 0,
          debtRemainingPaise: null,
          debtPrincipalPaise: null,
          percentPaid: null,
          loanConfigured: false,
        },
        profileSnapshot: {
          goals: [],
          habits: [],
          scheduleWindows: [],
          isEmpty: false,
          missingSlots: [],
        },
        providerKeys: {
          groq: "gsk_hot",
          gemini: null,
          mistral: null,
          openrouter: null,
          murf: "murf_hot_key",
          firecrawl: null,
        },
        settings: {
          ...DEFAULT_JARVIS_SETTINGS,
          activeVoiceProvider: "murf",
          activeVoiceId: "Gordon",
        },
        murfUsageChars: 1200,
        murfCoolingDown: false,
        cacheStatus: "hit",
      },
      prisma: {
        jarvisSettings: {
          findUnique: async () => {
            failIfPrismaTouched = true;
            return null;
          },
        },
      } as never,
      skipQuotaTracking: true,
      fetchImpl: (async (_url: unknown, init?: RequestInit) => {
        const headers = init?.headers as Record<string, string>;
        assert.equal(headers["api-key"], "murf_hot_key");
        return new Response(stream, { status: 200 });
      }) as typeof fetch,
    });

    assert.equal(failIfPrismaTouched, false);
    assert.equal(result.provider, "murf");
  });

  it("defers message DB writes into persistTurnFn while forwarding ASR alternatives hint cleanly", async () => {
    const createdRows: Array<{
      id?: string;
      role: string;
      content: string;
      metadata?: unknown;
    }> = [];
    let seenUserMessageToModel = "";

    const fakePrisma = {
      jarvisMessage: {
        findFirst: async () => null,
        findMany: async () => [],
        findUnique: async () => null,
        create: async ({
          data,
        }: {
          data: {
            id?: string;
            role: string;
            content: string;
            metadata?: unknown;
          };
        }) => {
          createdRows.push(data);
          return {
            id: data.id ?? `msg_${createdRows.length}`,
            role: data.role,
            content: data.content,
            metadata: data.metadata ?? null,
            createdAt: new Date(),
          };
        },
        update: async () => ({}),
      },
      jarvisProposal: {
        findMany: async () => [],
        findUnique: async () => null,
        create: async () => {
          throw new Error("unused");
        },
        updateMany: async () => ({ count: 0 }),
      },
      jarvisSettings: {
        findUnique: async () => ({
          ...DEFAULT_JARVIS_SETTINGS,
          orchestrationMode: "manual" as const,
        }),
      },
      lifeGoal: { findMany: async () => [] },
      habitDefinition: { findMany: async () => [] },
      scheduleWindow: { findMany: async () => [] },
      financeEntry: { findMany: async () => [] },
      knowledgeMemory: { findMany: async () => [] },
    };

    const res = await handleTestChatSubmission("check load amount", {
      prisma: fakePrisma as never,
      voiceMode: true,
      channel: "voice",
      skipFactExtraction: true,
      assistantMessageId: "upfront-uuid-123",
      deferPersistence: true,
      asrAlternativesHint:
        '[ASR alternatives: "check load amount" | "check loan amount"]',
      getActivePersonaFn: async () => ({
        id: "p1",
        version: 1,
        systemPrompt: "You are JARVIS.",
        changeSummary: "init",
        isActive: true,
        createdAt: new Date(),
      }),
      searchSimilarMemoryFn: async () => [],
      completionFn: async (opts) => {
        const last = opts.messages[opts.messages.length - 1];
        seenUserMessageToModel = last?.content ?? "";
        return {
          content: "Did you mean loan amount?",
          provider: "groq",
          model: "qwen/qwen3.8-27b",
          tier: "fast",
          promptTokens: 20,
          completionTokens: 8,
          totalTokens: 28,
          latencyMs: 12,
        };
      },
    });

    assert.equal(res.assistantMessageId, "upfront-uuid-123");
    assert.equal(createdRows.length, 0);
    assert.ok(
      seenUserMessageToModel.includes(
        '[ASR alternatives: "check load amount" | "check loan amount"]',
      ),
    );
    assert.ok(typeof res.persistTurnFn === "function");
    await res.persistTurnFn!();
    assert.equal(createdRows.length, 2);
    assert.equal(createdRows[0]!.content, "check load amount");
    assert.equal(createdRows[1]!.id, "upfront-uuid-123");
  });

  it("forwards streamHooks.onToken in handleTestChatSubmission for LLM TTFT capture", async () => {
    const savedMessages: Array<{
      id: string;
      role: string;
      content: string;
      metadata?: unknown;
      createdAt: Date;
    }> = [];
    const fakePrisma = {
      jarvisMessage: {
        findFirst: async () => null,
        findMany: async () => [],
        findUnique: async () => null,
        create: async ({
          data,
        }: {
          data: { role: string; content: string; metadata?: unknown };
        }) => {
          const row = {
            id: `msg_${savedMessages.length + 1}`,
            role: data.role,
            content: data.content,
            metadata: data.metadata ?? null,
            createdAt: new Date(),
          };
          savedMessages.push(row);
          return row;
        },
        update: async () => ({}),
      },
      jarvisProposal: {
        findMany: async () => [],
        findUnique: async () => null,
        create: async () => {
          throw new Error("unused");
        },
        updateMany: async () => ({ count: 0 }),
      },
      jarvisSettings: {
        findUnique: async () => ({
          ...DEFAULT_JARVIS_SETTINGS,
          orchestrationMode: "manual" as const,
        }),
      },
      lifeGoal: { findMany: async () => [] },
      habitDefinition: { findMany: async () => [] },
      scheduleWindow: { findMany: async () => [] },
      financeEntry: { findMany: async () => [] },
      knowledgeMemory: { findMany: async () => [] },
    };

    let firstTokenAt: number | null = null;
    const llmStartAt = performance.now();
    const res = await handleTestChatSubmission("Status check", {
      prisma: fakePrisma as never,
      voiceMode: true,
      channel: "voice",
      skipFactExtraction: true,
      getActivePersonaFn: async () => ({
        id: "p1",
        version: 1,
        systemPrompt: "You are JARVIS.",
        changeSummary: "init",
        isActive: true,
        createdAt: new Date(),
      }),
      searchSimilarMemoryFn: async () => [],
      streamHooks: {
        onToken: (delta) => {
          if (firstTokenAt === null && delta.trim().length > 0) {
            firstTokenAt = performance.now();
          }
        },
      },
      streamCompletionFn: async (_opts, callbacks) => {
        await new Promise((r) => setTimeout(r, 20));
        callbacks?.onToken?.("All ");
        await new Promise((r) => setTimeout(r, 20));
        callbacks?.onToken?.("clear.");
        return {
          content: "All clear.",
          provider: "gemini",
          model: "gemini-4-hydrogen",
          tier: "fast",
          promptTokens: 10,
          completionTokens: 2,
          totalTokens: 12,
          latencyMs: 40,
        };
      },
    });
    const llmEndAt = performance.now();

    assert.equal(res.reply, "All clear.");
    assert.ok(firstTokenAt !== null);
    const ttft = firstTokenAt - llmStartAt;
    const total = llmEndAt - llmStartAt;
    assert.ok(ttft >= 15);
    assert.ok(total >= ttft + 15);
  });
});
