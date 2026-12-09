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
import { getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import { requireAdminSession } from "@/server/auth/session";
import { classifyBrowserIntent } from "@/server/jarvis/browser/intent-router";
import {
  runDeferredFactExtraction,
  streamChatSubmission,
} from "@/server/jarvis/chat-service";
import type { ActionChip } from "@/server/jarvis/formatters/outbound-formatter";
import type {
  ExecutionTracePayload,
  ExecutionTraceStep,
} from "@/server/jarvis/graph/state";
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
const SESSION_COOKIE = "portfolio_admin_session";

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
  const fastApiBase = getFastApiBaseUrl();

  if (fastApiBase) {
    const cookieToken = request.cookies.get(SESSION_COOKIE)?.value;
    try {
      const upstream = await fetch(`${fastApiBase}/api/jarvis/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(cookieToken
            ? { cookie: `${SESSION_COOKIE}=${cookieToken}` }
            : {}),
        },
        body: JSON.stringify({ message: cleanInput, voiceMode }),
        signal: request.signal,
        cache: "no-store",
      });

      if (upstream.ok && upstream.body) {
        return new Response(upstream.body, {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
          },
        });
      }

      const detail = await upstream.text().catch(() => "");
      const encoder = new TextEncoder();
      return new Response(
        encoder.encode(
          formatSseEvent("error_diagnostic", {
            code: "FASTAPI_UPSTREAM_ERROR",
            title: "Backend Chat Service Error",
            explanation:
              detail.slice(0, 200) ||
              `FastAPI returned HTTP ${upstream.status}.`,
            remediationAction: {
              label: "Retry",
              type: "retry",
              retryPrompt: cleanInput.slice(0, 500),
            },
          }),
        ),
        {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
          },
        },
      );
    } catch (err) {
      const encoder = new TextEncoder();
      const reason =
        err instanceof Error ? err.message : "Unable to reach FastAPI backend.";
      return new Response(
        encoder.encode(
          formatSseEvent("error_diagnostic", {
            code: "FASTAPI_UNREACHABLE",
            title: "Backend Service Unreachable",
            explanation: reason.slice(0, 200),
            remediationAction: {
              label: "Retry",
              type: "retry",
              retryPrompt: cleanInput.slice(0, 500),
            },
          }),
        ),
        {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
          },
        },
      );
    }
  }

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

      const sendPing = () => {
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          // Ignore enqueue failures if client disconnected early.
        }
      };

      const pingTimer = setInterval(sendPing, 15_000);
      if (typeof (pingTimer as { unref?: () => void }).unref === "function") {
        pingTimer.unref();
      }

      const streamStart = performance.now();
      const traceSteps: ExecutionTraceStep[] = [];
      let activePlanStepId: string | null = null;
      let activeAgentStepId: string | null = null;
      const activeToolStepIds = new Map<
        string,
        { id: string; start: number }
      >();

      const pushStepStart = (
        phase: ExecutionTraceStep["phase"],
        title: string,
        detail?: string,
      ) => {
        const stepId = `step_${traceSteps.length + 1}`;
        const step: ExecutionTraceStep = {
          stepId,
          phase,
          title,
          ...(detail ? { detail } : {}),
          status: "running",
          thinkingChunks: [],
        };
        traceSteps.push(step);
        send("step_start", {
          stepId,
          phase,
          title,
          ...(detail ? { detail } : {}),
        });
        return stepId;
      };

      const pushStepComplete = (
        stepId: string,
        status: ExecutionTraceStep["status"],
        latencyMs: number,
        summary?: string,
      ) => {
        const step = traceSteps.find((s) => s.stepId === stepId);
        if (step) {
          step.status = status;
          step.latencyMs = latencyMs;
          if (summary) step.summary = summary;
        }
        send("step_complete", {
          stepId,
          status,
          latencyMs,
          ...(summary ? { summary } : {}),
        });
      };

      try {
        const browserDecision = classifyBrowserIntent(cleanInput, "ask");
        if (browserDecision.action !== "none") {
          const intentStep = pushStepStart(
            "thinking",
            `Understood intent: ${cleanInput.slice(0, 72)}`,
          );
          send("thinking_delta", {
            stepId: intentStep,
            summaryChunk: `Detected ${browserDecision.siteLabel} browser intent (${browserDecision.action}).`,
          });
          pushStepComplete(intentStep, "ok", 12, browserDecision.reason);

          if (
            (browserDecision.action === "ask_disambiguation" ||
              browserDecision.action === "open_external") &&
            browserDecision.targetUrl
          ) {
            const prefStep = pushStepStart(
              "routing",
              "Checked browser preferences: Smart Ask Mode active",
            );
            const extChip: ActionChip = {
              id: `browser_open_external:${Date.now()}`,
              kind: "browser_open_external",
              label: `↗ Open in My Browser / ${browserDecision.siteLabel}`,
              url: browserDecision.targetUrl,
              siteLabel: browserDecision.siteLabel,
            };
            const chips: ActionChip[] =
              browserDecision.action === "ask_disambiguation"
                ? [
                    extChip,
                    {
                      id: `browser_start_docker:${Date.now()}`,
                      kind: "browser_start_docker",
                      label: "🖥 Open in Docker Browser (Live View)",
                      url: browserDecision.targetUrl,
                      objective: browserDecision.objective,
                      mode: "web_action",
                    },
                  ]
                : [extChip];

            const reply =
              browserDecision.action === "ask_disambiguation"
                ? `Where should I open **${browserDecision.siteLabel}**?\n\n${browserDecision.reason}`
                : `Ready to open **${browserDecision.siteLabel}** in your browser: [${browserDecision.targetUrl}](${browserDecision.targetUrl})`;

            pushStepComplete(
              prefStep,
              "ok",
              8,
              `Prepared launch options for ${browserDecision.siteLabel}`,
            );
            const tracePayload: ExecutionTracePayload = {
              steps: traceSteps,
              totalLatencyMs: Math.max(
                1,
                Math.round(performance.now() - streamStart),
              ),
              specialist: "browser",
            };
            send("token", { delta: reply });
            send("done", {
              reply,
              messageId: `browser_msg_${Date.now()}`,
              assistantMessageId: `browser_msg_${Date.now()}`,
              proposals: [],
              createdProposals: [],
              mutatedDomains: [],
              executedTools: [],
              actionChips: chips,
              executionTrace: tracePayload,
              latencyMs: tracePayload.totalLatencyMs,
            });
            return;
          }

          if (browserDecision.action === "start_docker") {
            const prefStep = pushStepStart(
              "browser",
              "Checking Docker browser worker availability",
            );
            pushStepComplete(
              prefStep,
              "warning",
              15,
              "FastAPI Docker worker is not connected (FASTAPI_INTERNAL_URL unset).",
            );
            send("error_diagnostic", {
              code: "FASTAPI_WORKER_REQUIRED",
              title: "Docker Browser Worker Not Connected",
              explanation:
                "Live Docker Chromium sessions require the FastAPI + ARQ worker stack (FASTAPI_INTERNAL_URL). You can open this site in your own browser instead.",
              remediationAction: browserDecision.targetUrl
                ? {
                    label: "Open in My Browser",
                    type: "open_external",
                    url: browserDecision.targetUrl,
                  }
                : {
                    label: "Check Browser Settings",
                    type: "navigate",
                    route: "/admin/settings",
                  },
            });
            return;
          }
        }

        await runWithUsageCollector(usagePromises, async () => {
          activePlanStepId = pushStepStart(
            "routing",
            "Planning specialist execution",
          );
          const outcome = await streamChatSubmission(
            cleanInput,
            {
              onToken: (delta) => {
                send("token", { delta });
              },
              onToolStart: (name) => {
                const sid = pushStepStart("tool", `Running ${name}`);
                activeToolStepIds.set(name, {
                  id: sid,
                  start: performance.now(),
                });
                send("tool_start", { name });
              },
              onToolDone: (name, latencyMs, ok) => {
                const tracked = activeToolStepIds.get(name);
                if (tracked) {
                  pushStepComplete(
                    tracked.id,
                    ok ? "ok" : "warning",
                    latencyMs,
                    ok ? `${name} completed` : `${name} returned warning`,
                  );
                  activeToolStepIds.delete(name);
                }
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
                  const sid = pushStepStart("tool", `Running ${name}`);
                  activeToolStepIds.set(name, {
                    id: sid,
                    start: performance.now(),
                  });
                  send("tool_start", { name });
                },
                onToolDone: (name, latencyMs, ok) => {
                  const tracked = activeToolStepIds.get(name);
                  if (tracked) {
                    pushStepComplete(
                      tracked.id,
                      ok ? "ok" : "warning",
                      latencyMs,
                      ok ? `${name} completed` : `${name} returned warning`,
                    );
                    activeToolStepIds.delete(name);
                  }
                  send("tool_done", { name, latencyMs, ok });
                },
                onPlanCreated: (payload) => {
                  if (activePlanStepId) {
                    pushStepComplete(
                      activePlanStepId,
                      "ok",
                      Math.max(1, Math.round(performance.now() - streamStart)),
                      `Planned ${payload.tasks.length} task(s) via ${payload.entry}`,
                    );
                    activePlanStepId = null;
                  }
                  send("plan_created", payload);
                },
                onAgentStart: (payload) => {
                  activeAgentStepId = pushStepStart(
                    "thinking",
                    `Running ${payload.agent} (${payload.model})`,
                  );
                  send("agent_start", payload);
                },
                onAgentDone: (payload) => {
                  if (activeAgentStepId) {
                    pushStepComplete(
                      activeAgentStepId,
                      payload.ok ? "ok" : "warning",
                      payload.latencyMs,
                      `${payload.agent} finished`,
                    );
                    activeAgentStepId = null;
                  }
                  send("agent_done", payload);
                },
                onRagRetrieved: (payload) => {
                  const memId = pushStepStart(
                    "memory",
                    `Retrieved ${payload.chunkCount} memory chunks`,
                  );
                  pushStepComplete(memId, "ok", payload.sqlLatencyMs);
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

          const executionTrace: ExecutionTracePayload = {
            steps: traceSteps,
            totalLatencyMs: outcome.response.latencyMs,
            specialist: outcome.response.routeTrace?.agents?.[0]?.agent,
            provider: outcome.response.provider,
            model: outcome.response.model,
          };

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
            executionTrace,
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
          send("error_diagnostic", {
            code:
              safeErr.errorKind === "timeout"
                ? "CHAT_TURN_TIMEOUT"
                : "CHAT_TURN_FAILED",
            title: "Unable to Complete Request",
            explanation: safeErr.text,
            remediationAction: {
              label: "Retry",
              type: "retry",
              retryPrompt: cleanInput.slice(0, 500),
            },
            refId: safeErr.refId,
            actionChips: safeErr.retryChip ? [safeErr.retryChip] : [],
          });
        }
      } finally {
        clearInterval(pingTimer);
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
