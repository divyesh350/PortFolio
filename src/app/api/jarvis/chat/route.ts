/**
 * @file route.ts
 * @description Server-Sent Events (SSE) chat endpoint for JARVIS Command Center.
 *              Streams assistant tokens and live tool latency pills, emits domain mutations,
 *              and schedules fact extraction and API usage inserts inside Next.js `after()`.
 *
 * @responsibilities
 * - Enforce admin JWT authentication.
 * - Validate input via Zod schema and redact leaked credentials.
 * - Stream SSE events: `token`, `tool_start`, `tool_done`, `mutated_domains`, `done`, `error`.
 * - Run deferred pgvector fact extraction and LlmUsageLog persistence inside `after()`.
 *
 * @dependencies
 * - next/server: NextRequest, after()
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/chat-service.ts: streamChatSubmission, runDeferredFactExtraction
 * - src/server/jarvis/redaction.ts: redactSecrets
 * - src/server/jarvis/usage-log.ts: runWithUsageCollector
 * - src/server/validators/jarvis.schema.ts: sendChatMessageSchema
 *
 * @usedBy
 * - src/components/admin/jarvis/command-chat.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { after, type NextRequest } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import {
  runDeferredFactExtraction,
  streamChatSubmission,
} from "@/server/jarvis/chat-service";
import { buildReadToolSummaryExcerpt } from "@/server/jarvis/graph/tool-result-digest";
import { refreshRollingSummaryInAfter } from "@/server/jarvis/graph/rolling-summary";
import { detectAndPersistPersonaRule } from "@/server/jarvis/rag/rule-detector";
import { redactSecrets } from "@/server/jarvis/redaction";
import { toUserFacingError } from "@/server/jarvis/user-facing-error";
import {
  classifyErrorKind,
  recordApiUsage,
  runWithUsageCollector,
} from "@/server/jarvis/usage-log";
import { sendChatMessageSchema } from "@/server/validators/jarvis.schema";

export const maxDuration = 60;
const ROUTE_DEADLINE_MS = 52_000;

const chatStreamRequestSchema = sendChatMessageSchema.extend({
  voiceMode: z.boolean().optional(),
});

function formatSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function POST(request: NextRequest): Promise<Response> {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "Invalid JSON request body." },
      { status: 400 },
    );
  }

  const parsed = chatStreamRequestSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid message payload." },
      { status: 400 },
    );
  }

  const cleanInput = redactSecrets(parsed.data.message);
  const voiceMode = parsed.data.voiceMode ?? false;

  const encoder = new TextEncoder();
  const usagePromises: Promise<void>[] = [];
  let deferredWork: (() => Promise<void>) | null = null;
  let abortDeadlineStream: (() => void) | null = null;
  let markStreamSettled!: () => void;
  const streamSettled = new Promise<void>((resolve) => {
    markStreamSettled = resolve;
  });

  // Register after() synchronously before returning Response so Hobby isolates stay awake
  // through stream completion, fact extraction, and LlmUsageLog writes.
  after(async () => {
    await streamSettled;
    const tasks: Promise<unknown>[] = [...usagePromises];
    if (deferredWork) {
      tasks.push(deferredWork());
    }
    await Promise.allSettled(tasks);
  });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const deadlineController = new AbortController();
      abortDeadlineStream = () => deadlineController.abort();
      const onClientAbort = () =>
        deadlineController.abort(request.signal.reason);
      if (request.signal.aborted) {
        deadlineController.abort(request.signal.reason);
      } else {
        request.signal.addEventListener("abort", onClientAbort, { once: true });
      }
      const deadlineTimer = setTimeout(() => {
        deadlineController.abort(
          Object.assign(
            new Error(`Request deadline exceeded after ${ROUTE_DEADLINE_MS}ms`),
            { statusCode: 504, name: "TimeoutError" },
          ),
        );
      }, ROUTE_DEADLINE_MS);
      if (
        typeof (deadlineTimer as { unref?: () => void }).unref === "function"
      ) {
        deadlineTimer.unref();
      }

      const send = (event: string, payload: unknown) => {
        try {
          controller.enqueue(encoder.encode(formatSseEvent(event, payload)));
        } catch {
          // Ignore enqueue failures if client disconnected early.
        }
      };

      const streamStart = performance.now();

      try {
        await runWithUsageCollector(usagePromises, async () => {
          const outcome = await streamChatSubmission(
            cleanInput,
            {
              onToken: (delta) => {
                send("token", { delta });
              },
              onToolStart: (name) => {
                send("tool_start", { name });
              },
              onToolDone: (name, latencyMs, ok) => {
                send("tool_done", { name, latencyMs, ok });
              },
            },
            {
              voiceMode,
              channel: voiceMode ? "voice" : "web",
              signal: deadlineController.signal,
              streamHooks: {
                onToken: (delta) => {
                  send("token", { delta });
                },
                onToolStart: (name) => {
                  send("tool_start", { name });
                },
                onToolDone: (name, latencyMs, ok) => {
                  send("tool_done", { name, latencyMs, ok });
                },
                onPlanCreated: (payload) => {
                  send("plan_created", payload);
                },
                onAgentStart: (payload) => {
                  send("agent_start", payload);
                },
                onAgentDone: (payload) => {
                  send("agent_done", payload);
                },
                onRagRetrieved: (payload) => {
                  send("rag_retrieved", payload);
                },
              },
            },
          );

          deferredWork = async () => {
            await Promise.allSettled([
              outcome.shouldExtractFacts
                ? runDeferredFactExtraction(
                    outcome.cleanInput,
                    outcome.response.reply,
                    outcome.retrievedMemories,
                  )
                : Promise.resolve(),
              outcome.shouldExtractFacts
                ? detectAndPersistPersonaRule(
                    outcome.cleanInput,
                    outcome.response.reply,
                    {
                      sourceMessageId: outcome.response.assistantMessageId,
                    },
                  )
                : Promise.resolve(),
              outcome.response.routeTrace
                ? refreshRollingSummaryInAfter(
                    outcome.cleanInput,
                    outcome.response.reply,
                    {
                      readToolExcerpt: buildReadToolSummaryExcerpt(
                        outcome.response.executedTools ?? [],
                      ),
                    },
                  )
                : Promise.resolve(),
            ]);
          };

          const mutatedDomains = outcome.response.mutatedDomains ?? [];
          if (mutatedDomains.length > 0 || outcome.response.financeSummary) {
            send("mutated_domains", {
              domains: mutatedDomains,
              financeSummary: outcome.response.financeSummary ?? null,
            });
          }

          send("done", {
            reply: outcome.response.reply,
            messageId: outcome.response.assistantMessageId,
            assistantMessageId: outcome.response.assistantMessageId,
            proposals: outcome.response.createdProposals ?? [],
            createdProposals: outcome.response.createdProposals ?? [],
            pendingProposals: outcome.response.pendingProposals ?? undefined,
            pendingQuestion: outcome.response.pendingQuestion ?? null,
            mutatedDomains,
            financeSummary: outcome.response.financeSummary ?? null,
            executedTools: outcome.response.executedTools ?? [],
            actionChips: outcome.response.actionChips ?? [],
            places: outcome.response.places ?? null,
            routeTrace: outcome.response.routeTrace ?? null,
            route_class:
              outcome.response.routeTrace?.routeClass ??
              (outcome.response.model === "state-query" ? "state-query" : null),
            provider: outcome.response.provider,
            model: outcome.response.model,
            latencyMs: outcome.response.latencyMs,
          });
        });
      } catch (err: unknown) {
        if (!request.signal.aborted) {
          const rootErr =
            deadlineController.signal.aborted &&
            deadlineController.signal.reason
              ? deadlineController.signal.reason
              : err;
          const safeErr = toUserFacingError({
            err: rootErr,
            mutated: false,
            retryPrompt: cleanInput,
            channel: voiceMode ? "voice" : "web",
          });
          if (usagePromises.length === 0) {
            await runWithUsageCollector(usagePromises, async () => {
              const statusCode =
                typeof (rootErr as { statusCode?: unknown })?.statusCode ===
                "number"
                  ? (rootErr as { statusCode: number }).statusCode
                  : safeErr.errorKind === "timeout"
                    ? 504
                    : 500;
              recordApiUsage({
                surface: "chat",
                operation: "completion",
                provider: "jarvis-router",
                model: "sse-route",
                tier: voiceMode ? "voice" : "ops",
                latencyMs: Math.round(performance.now() - streamStart),
                statusCode,
                errorKind: classifyErrorKind(rootErr, statusCode),
                errorMessage: (rootErr instanceof Error
                  ? rootErr.message
                  : safeErr.text
                ).slice(0, 180),
              });
            });
          }
          send("error", {
            message: safeErr.text,
            refId: safeErr.refId,
            actionChips: safeErr.retryChip ? [safeErr.retryChip] : [],
          });
        }
      } finally {
        clearTimeout(deadlineTimer);
        request.signal.removeEventListener("abort", onClientAbort);
        if (usagePromises.length > 0) {
          const pending = [...usagePromises];
          let flushTimer: ReturnType<typeof setTimeout> | null = null;
          await Promise.race([
            Promise.allSettled(pending),
            new Promise<void>((resolve) => {
              flushTimer = setTimeout(resolve, 2000);
              flushTimer.unref?.();
            }),
          ]).finally(() => {
            if (flushTimer) clearTimeout(flushTimer);
          });
        }
        markStreamSettled();
        try {
          controller.close();
        } catch {
          // Stream may already be closed.
        }
      }
    },
    cancel() {
      abortDeadlineStream?.();
      markStreamSettled();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
