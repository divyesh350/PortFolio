/**
 * @file workflow.ts
 * @description Compiled LangGraph `StateGraph` orchestrator for JARVIS v4.
 *              Runs the 0ms pre-router, Groq 20B planner with `Send()` parallel fan-out,
 *              six scoped specialist nodes, and conditional synthesizer bypass for 1-task turns.
 *
 * @responsibilities
 * - Assemble `StateGraph(JarvisGraphState)` with `pre_router`, `planner`, 6 specialist nodes, and `synthesizer`.
 * - Fan out 1..N subtasks via LangGraph `Send()` capped at `maxParallelAgents`.
 * - Bypass `synthesizer` completely when `tasks.length === 1` so the single agent streams directly.
 * - Return reply, executed tools, created proposals, mutated domains, and full `RouteTrace`.
 *
 * @dependencies
 * - @langchain/langgraph: END, Send, START, StateGraph
 * - src/server/jarvis/chat-service.ts: guardUnverifiedApprovalReply (avoid cycle by passing or keeping guard at chat-service)
 * - src/server/jarvis/graph/planner.ts: planTurnTasks, preRouteTurn
 * - src/server/jarvis/graph/rolling-summary.ts: loadRollingSummary
 * - src/server/jarvis/graph/state.ts: JarvisGraphState, JarvisGraphRuntimeContext, RouteTrace
 * - src/server/jarvis/graph/synthesizer.ts: synthesizeAgentResults
 * - src/server/jarvis/graph/agents/*
 *
 * @usedBy
 * - src/server/jarvis/chat-service.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import type { RunnableConfig } from "@langchain/core/runnables";
import { END, Send, START, StateGraph } from "@langchain/langgraph";
import {
  mergeActionChips,
  type ActionChip,
} from "../formatters/outbound-formatter";
import { runBrainAgentNode } from "./agents/brain-agent";
import { runFinanceAgentNode } from "./agents/finance-agent";
import { runOpsAgentNode } from "./agents/ops-agent";
import { runResearchAgentNode } from "./agents/research-agent";
import { runStrategyAgentNode } from "./agents/strategy-agent";
import { runVoiceAgentNode } from "./agents/voice-agent";
import { planTurnTasks, preRouteTurn } from "./planner";
import { buildReadToolDigest } from "./tool-result-digest";
import { loadRollingSummary } from "./rolling-summary";
import {
  JarvisGraphState,
  type JarvisChannel,
  type JarvisGraphRuntimeContext,
  type JarvisGraphStateType,
  type RouteTrace,
} from "./state";
import { synthesizeAgentResults } from "./synthesizer";

function getCtx(config?: RunnableConfig): JarvisGraphRuntimeContext {
  const ctx = (config?.configurable as { ctx?: JarvisGraphRuntimeContext })
    ?.ctx;
  if (!ctx) {
    throw new Error("JarvisGraphRuntimeContext missing from LangGraph config.");
  }
  return ctx;
}

async function preRouterNode(
  state: JarvisGraphStateType,
  config?: RunnableConfig,
) {
  const ctx = getCtx(config);
  const pre = preRouteTurn(
    state.userInput,
    state.channel,
    ctx.definedHabitNames,
    state.recentSummary,
    ctx.pendingProposals,
  );
  if (!pre) {
    return {
      preRoutedEntry: "planner" as const,
      tasks: [],
    };
  }

  ctx.streamHooks?.onPlanCreated?.({
    entry: pre.entry,
    tasks: pre.tasks.map((t) => ({
      id: t.id,
      agent: t.agent,
      label: t.label,
      thinkingLevel: t.thinkingLevel,
      needsRag: t.needsRag,
    })),
  });

  return {
    preRoutedEntry: pre.entry,
    tasks: pre.tasks,
  };
}

async function plannerNode(
  state: JarvisGraphStateType,
  config?: RunnableConfig,
) {
  const ctx = getCtx(config);
  const planned = await planTurnTasks(
    state.userInput,
    state.recentSummary,
    ctx,
  );

  ctx.streamHooks?.onPlanCreated?.({
    entry: planned.entry,
    tasks: planned.tasks.map((t) => ({
      id: t.id,
      agent: t.agent,
      label: t.label,
      thinkingLevel: t.thinkingLevel,
      needsRag: t.needsRag,
    })),
  });

  return {
    preRoutedEntry: planned.entry,
    tasks: planned.tasks,
  };
}

async function synthesizerNode(
  state: JarvisGraphStateType,
  config?: RunnableConfig,
) {
  const ctx = getCtx(config);
  const res = await synthesizeAgentResults(
    state.userInput,
    state.agentResults,
    ctx,
  );
  return {
    finalResponse: res.finalResponse,
    synthesizerMeta: res.synthesizerMeta,
  };
}

function routeAfterPreRouter(state: JarvisGraphStateType) {
  if (state.tasks.length > 0) {
    return state.tasks.map(
      (task) => new Send(task.agent, { ...state, activeTask: task }),
    );
  }
  return "planner";
}

function fanOutPlannedTasks(state: JarvisGraphStateType) {
  return state.tasks.map(
    (task) => new Send(task.agent, { ...state, activeTask: task }),
  );
}

function routeAfterAgent(state: JarvisGraphStateType) {
  if (state.tasks.length <= 1) {
    return END;
  }
  return "synthesizer";
}

const graphBuilder = new StateGraph(JarvisGraphState)
  .addNode("pre_router", preRouterNode)
  .addNode("planner", plannerNode)
  .addNode("VoiceAgent", runVoiceAgentNode)
  .addNode("OpsAgent", runOpsAgentNode)
  .addNode("FinanceAgent", runFinanceAgentNode)
  .addNode("ResearchAgent", runResearchAgentNode)
  .addNode("BrainAgent", runBrainAgentNode)
  .addNode("StrategyAgent", runStrategyAgentNode)
  .addNode("synthesizer", synthesizerNode)
  .addEdge(START, "pre_router")
  .addConditionalEdges("pre_router", routeAfterPreRouter, [
    "planner",
    "VoiceAgent",
    "OpsAgent",
    "FinanceAgent",
    "ResearchAgent",
    "BrainAgent",
    "StrategyAgent",
  ])
  .addConditionalEdges("planner", fanOutPlannedTasks, [
    "VoiceAgent",
    "OpsAgent",
    "FinanceAgent",
    "ResearchAgent",
    "BrainAgent",
    "StrategyAgent",
  ])
  .addConditionalEdges("VoiceAgent", routeAfterAgent, {
    synthesizer: "synthesizer",
    [END]: END,
  })
  .addConditionalEdges("OpsAgent", routeAfterAgent, {
    synthesizer: "synthesizer",
    [END]: END,
  })
  .addConditionalEdges("FinanceAgent", routeAfterAgent, {
    synthesizer: "synthesizer",
    [END]: END,
  })
  .addConditionalEdges("ResearchAgent", routeAfterAgent, {
    synthesizer: "synthesizer",
    [END]: END,
  })
  .addConditionalEdges("BrainAgent", routeAfterAgent, {
    synthesizer: "synthesizer",
    [END]: END,
  })
  .addConditionalEdges("StrategyAgent", routeAfterAgent, {
    synthesizer: "synthesizer",
    [END]: END,
  })
  .addEdge("synthesizer", END);

export const compiledJarvisGraph = graphBuilder.compile();

export interface RunJarvisGraphInput {
  userInput: string;
  channel: JarvisChannel;
  recentSummary?: string;
  recentMessages?: Array<{ role: string; content: string }>;
  runtimeContext: JarvisGraphRuntimeContext;
}

export interface RunJarvisGraphOutput {
  reply: string;
  executedTools: JarvisGraphStateType["executedTools"];
  createdProposals: JarvisGraphStateType["createdProposals"];
  actionChips?: ActionChip[];
  mutatedDomains: JarvisGraphStateType["mutatedDomains"];
  verifiedApprovalExecuted: boolean;
  pendingQuestion: JarvisGraphStateType["pendingQuestion"];
  provider: string;
  model: string;
  latencyMs: number;
  routeTrace: RouteTrace;
}

function appendSpeakerLineIfMissing(
  lines: string[],
  label: "User" | "JARVIS",
  content: string,
): void {
  const clean = content.replace(/\s+/g, " ").trim();
  if (!clean) return;
  const capped = clean.length > 320 ? `${clean.slice(0, 317)}...` : clean;
  const snippet = clean.slice(0, 60).toLowerCase();
  const prefix = `${label.toLowerCase()}:`;
  const alreadyPresent = lines.some((line) => {
    const lower = line.trim().toLowerCase();
    return lower.startsWith(prefix) && lower.includes(snippet);
  });
  if (!alreadyPresent) {
    lines.push(`${label}: ${capped}`);
  }
}

function buildEffectiveRecentSummary(
  explicitSummary: string | undefined,
  loadedSummary: string,
  recentMessages?: Array<{ role: string; content: string }>,
): string {
  const baseSummary =
    explicitSummary !== undefined ? explicitSummary : loadedSummary;

  const msgs = (recentMessages ?? []).filter(
    (m) =>
      (m.role === "user" || m.role === "assistant") &&
      m.content.trim().length > 0,
  );
  if (msgs.length === 0) {
    return baseSummary;
  }

  let lastUserIdx = -1;
  let lastAssistantIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (lastUserIdx === -1 && msgs[i]!.role === "user") {
      lastUserIdx = i;
    }
    if (lastAssistantIdx === -1 && msgs[i]!.role === "assistant") {
      lastAssistantIdx = i;
    }
    if (lastUserIdx !== -1 && lastAssistantIdx !== -1) break;
  }

  const tailIndices = [lastUserIdx, lastAssistantIdx]
    .filter((idx) => idx >= 0)
    .sort((a, b) => a - b);

  const lines = baseSummary
    ? baseSummary
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
    : [];

  for (const idx of tailIndices) {
    const msg = msgs[idx]!;
    appendSpeakerLineIfMissing(
      lines,
      msg.role === "user" ? "User" : "JARVIS",
      msg.content,
    );
  }

  return lines.join("\n").trim();
}

/**
 * Executes the compiled JARVIS v4 LangGraph orchestrator for a single turn.
 */
export async function runJarvisGraph(
  input: RunJarvisGraphInput,
): Promise<RunJarvisGraphOutput> {
  const startTime = performance.now();
  const hotSummary = input.runtimeContext.hotContext?.rollingSummary;
  const loadedSummary =
    input.recentSummary !== undefined
      ? input.recentSummary
      : hotSummary !== undefined &&
          hotSummary !== null &&
          hotSummary.trim().length > 0
        ? hotSummary
        : await loadRollingSummary({
            recentMessages: input.recentMessages,
            skipRedis: hotSummary !== undefined,
          });
  const recentSummary = buildEffectiveRecentSummary(
    input.recentSummary,
    loadedSummary,
    input.recentMessages,
  );

  const lastAssistantMessage = (input.recentMessages ?? [])
    .slice()
    .reverse()
    .find(
      (m) =>
        m.role === "assistant" &&
        typeof m.content === "string" &&
        m.content.trim().length > 0,
    )?.content;

  const { classifyTurnIntent, resolveFollowUpWithContext } =
    await import("./planner");
  const followUp = resolveFollowUpWithContext(
    input.userInput,
    recentSummary,
    lastAssistantMessage,
  );
  const routeClass = classifyTurnIntent(followUp.resolvedInput, {
    channel: input.channel,
    recentSummary,
    lastAssistantMessage,
    pendingProposalsCount: input.runtimeContext.pendingProposals?.length ?? 0,
    definedHabitNames: input.runtimeContext.definedHabitNames,
  });

  // Deterministic 0-LLM fast path for pure SQL state queries in production graph calls.
  if (
    routeClass === "state-query" &&
    !input.runtimeContext.plannerFn &&
    !input.runtimeContext.createModelFn
  ) {
    const { answerStateQuery } = await import("../state-query-service");
    const answer = await answerStateQuery(followUp.resolvedInput, {
      channel: input.channel === "voice" ? "voice" : "web",
      prisma: input.runtimeContext.prisma as never,
      hotContext: input.runtimeContext.hotContext,
      recentSummary,
    });
    if (answer.reply) {
      input.runtimeContext.streamHooks?.onToken?.(answer.reply);
    }
    const stateLatencyMs = Math.round(performance.now() - startTime);
    return {
      reply: answer.reply,
      executedTools: [],
      createdProposals: [],
      actionChips: answer.actionChips,
      mutatedDomains: [],
      verifiedApprovalExecuted: false,
      pendingQuestion: null,
      provider: "system",
      model: "state-query",
      latencyMs: stateLatencyMs,
      routeTrace: {
        mode: "auto",
        channel: input.channel,
        entry: "state_query",
        routeClass: "state-query",
        plan: [],
        agents: [],
        synthesizer: { used: false },
        sharedPrefixTokens: 0,
      },
    };
  }

  const personaPrompt =
    input.runtimeContext.hotContext?.persona.systemPrompt ?? "";
  const sharedPrefixTokens = personaPrompt
    ? Math.ceil(personaPrompt.length / 4)
    : 320;

  const finalState = await compiledJarvisGraph.invoke(
    {
      userInput: followUp.resolvedInput,
      channel: input.channel,
      recentSummary,
    },
    {
      configurable: { ctx: input.runtimeContext },
    },
  );

  const latencyMs = Math.round(performance.now() - startTime);
  const primaryAgent = finalState.agentResults[0];
  const provider =
    finalState.synthesizerMeta?.provider ?? primaryAgent?.provider ?? "groq";
  const model =
    finalState.synthesizerMeta?.model ??
    primaryAgent?.model ??
    "openai/gpt-oss-20b";

  const primaryReply = finalState.finalResponse?.trim();
  const agentReplies = finalState.agentResults
    .map((r) => r.reply.trim())
    .filter(Boolean)
    .join("\n\n");
  const toolDigest = buildReadToolDigest(finalState.executedTools ?? [], {
    channel: input.channel,
  });
  const reply = primaryReply || agentReplies || toolDigest || "Completed.";

  const effectiveRouteClass =
    finalState.tasks.length > 1 && finalState.preRoutedEntry === "planner"
      ? "multi-intent"
      : routeClass;

  const routeTrace: RouteTrace = {
    mode: "auto",
    channel: input.channel,
    entry: finalState.preRoutedEntry,
    routeClass: effectiveRouteClass,
    plan: finalState.tasks.map((t) => ({
      id: t.id,
      agent: t.agent,
      label: t.label,
      thinkingLevel: t.thinkingLevel,
      needsRag: t.needsRag,
    })),
    agents: finalState.agentResults.map((a) => ({
      id: a.taskId,
      agent: a.agent,
      provider: a.provider,
      model: a.model,
      thinkingLevel: a.thinkingLevel,
      ...(a.rotationReason ? { rotationReason: a.rotationReason } : {}),
      latencyMs: a.latencyMs,
      ok: a.ok,
      inputTokens: a.inputTokens,
      outputTokens: a.outputTokens,
    })),
    ...(finalState.ragInfo ? { rag: finalState.ragInfo } : {}),
    synthesizer: finalState.synthesizerMeta ?? { used: false },
    sharedPrefixTokens,
  };

  const actionChips = mergeActionChips(
    finalState.agentResults.map((a) => a.data?.actionChips ?? []),
  );

  return {
    reply,
    executedTools: finalState.executedTools,
    createdProposals: finalState.createdProposals,
    actionChips,
    mutatedDomains: finalState.mutatedDomains,
    verifiedApprovalExecuted: finalState.verifiedApprovalExecuted,
    pendingQuestion: finalState.pendingQuestion,
    provider,
    model,
    latencyMs,
    routeTrace,
  };
}
