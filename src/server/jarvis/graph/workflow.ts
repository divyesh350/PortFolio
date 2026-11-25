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
import { runBrainAgentNode } from "./agents/brain-agent";
import { runFinanceAgentNode } from "./agents/finance-agent";
import { runOpsAgentNode } from "./agents/ops-agent";
import { runResearchAgentNode } from "./agents/research-agent";
import { runStrategyAgentNode } from "./agents/strategy-agent";
import { runVoiceAgentNode } from "./agents/voice-agent";
import { planTurnTasks, preRouteTurn } from "./planner";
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
  mutatedDomains: JarvisGraphStateType["mutatedDomains"];
  verifiedApprovalExecuted: boolean;
  pendingQuestion: JarvisGraphStateType["pendingQuestion"];
  provider: string;
  model: string;
  latencyMs: number;
  routeTrace: RouteTrace;
}

function buildEffectiveRecentSummary(
  explicitSummary: string | undefined,
  loadedSummary: string,
  recentMessages?: Array<{ role: string; content: string }>,
): string {
  if (explicitSummary !== undefined) {
    return explicitSummary;
  }

  const lastAssistant = [...(recentMessages ?? [])]
    .reverse()
    .find((m) => m.role === "assistant" && m.content.trim().length > 0);
  if (!lastAssistant) {
    return loadedSummary;
  }

  const cleanAssistant = lastAssistant.content.replace(/\s+/g, " ").trim();
  const snippet = cleanAssistant.slice(0, 80);
  if (!loadedSummary) {
    return `JARVIS: ${cleanAssistant.slice(0, 400)}`;
  }
  if (snippet && loadedSummary.includes(snippet)) {
    return loadedSummary;
  }
  return `${loadedSummary}\nJARVIS: ${cleanAssistant.slice(0, 320)}`.trim();
}

/**
 * Executes the compiled JARVIS v4 LangGraph orchestrator for a single turn.
 */
export async function runJarvisGraph(
  input: RunJarvisGraphInput,
): Promise<RunJarvisGraphOutput> {
  const startTime = performance.now();
  const loadedSummary =
    input.recentSummary !== undefined
      ? input.recentSummary
      : await loadRollingSummary({ recentMessages: input.recentMessages });
  const recentSummary = buildEffectiveRecentSummary(
    input.recentSummary,
    loadedSummary,
    input.recentMessages,
  );

  const personaPrompt =
    input.runtimeContext.hotContext?.persona.systemPrompt ?? "";
  const sharedPrefixTokens = personaPrompt
    ? Math.ceil(personaPrompt.length / 4)
    : 320;

  const finalState = await compiledJarvisGraph.invoke(
    {
      userInput: input.userInput,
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

  const reply =
    finalState.finalResponse ||
    finalState.agentResults
      .map((r) => r.reply)
      .filter(Boolean)
      .join("\n\n") ||
    "Completed.";

  const routeTrace: RouteTrace = {
    mode: "auto",
    channel: input.channel,
    entry: finalState.preRoutedEntry,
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
      latencyMs: a.latencyMs,
      ok: a.ok,
      inputTokens: a.inputTokens,
      outputTokens: a.outputTokens,
    })),
    ...(finalState.ragInfo ? { rag: finalState.ragInfo } : {}),
    synthesizer: finalState.synthesizerMeta ?? { used: false },
    sharedPrefixTokens,
  };

  return {
    reply,
    executedTools: finalState.executedTools,
    createdProposals: finalState.createdProposals,
    mutatedDomains: finalState.mutatedDomains,
    verifiedApprovalExecuted: finalState.verifiedApprovalExecuted,
    pendingQuestion: finalState.pendingQuestion,
    provider,
    model,
    latencyMs,
    routeTrace,
  };
}
