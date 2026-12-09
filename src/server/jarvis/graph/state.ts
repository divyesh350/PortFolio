/**
 * @file state.ts
 * @description Typed LangGraph state annotation, route trace types, SSE hook contracts,
 *              and runtime context passed through `configurable.ctx` for JARVIS v4.
 *
 * @responsibilities
 * - Define `JarvisGraphState` via `@langchain/langgraph` `Annotation.Root`.
 * - Provide append-only reducers for parallel `Send()` agent execution (`agentResults`,
 *   `executedTools`, `createdProposals`, `mutatedDomains`, `verifiedApprovalExecuted`).
 * - Define `RouteTrace` persisted on `JarvisMessage.metadata.route` and sent on SSE `done`.
 * - Define `GraphStreamHooks` for `plan_created`, `agent_start`, `agent_done`, `rag_retrieved`,
 *   `token`, `tool_start`, and `tool_done`.
 *
 * @dependencies
 * - @langchain/langgraph: Annotation
 * - src/server/jarvis/hot-cache.ts: HotJarvisTurnContext
 * - src/server/jarvis/proposal-repository.ts: JarvisProposalRecord, MutatedDomain, ProposalPrismaClient
 * - src/server/jarvis/router/gemini-hydrogen.ts: ThinkingLevel
 * - src/server/jarvis/router/model-factory.ts: AgentModelProfile, RoutedChatModelOptions, RoutedChatModelResult
 * - src/server/jarvis/tool-orchestrator.ts: ExecutedToolRecord, PendingQuestionPrompt, ToolLoopStreamHooks
 * - src/server/jarvis/types.ts: LlmProviderName
 *
 * @usedBy
 * - src/server/jarvis/graph/planner.ts
 * - src/server/jarvis/graph/synthesizer.ts
 * - src/server/jarvis/graph/workflow.ts
 * - src/server/jarvis/graph/agents/*
 * - src/server/jarvis/chat-service.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { Annotation } from "@langchain/langgraph";
import type { ActionChip } from "../formatters/outbound-formatter";
import type { HotCacheRedisClient, HotJarvisTurnContext } from "../hot-cache";
import type {
  JarvisProposalRecord,
  MutatedDomain,
  ProposalPrismaClient,
} from "../proposal-repository";
import type { ThinkingLevel } from "../router/gemini-hydrogen";
import type {
  AgentModelProfile,
  RoutedChatModelOptions,
  RoutedChatModelResult,
} from "../router/model-factory";
import type {
  ExecutedToolRecord,
  PendingQuestionPrompt,
  ToolLoopStreamHooks,
} from "../tool-orchestrator";
import type { LlmProviderName } from "../types";

export type JarvisChannel = "web" | "voice" | "telegram";

export type SpecialistAgentName =
  | "VoiceAgent"
  | "OpsAgent"
  | "FinanceAgent"
  | "ResearchAgent"
  | "BrainAgent"
  | "StrategyAgent";

export type TurnRouteClass =
  | "state-query"
  | "single-write"
  | "approval"
  | "assertion"
  | "chit-chat"
  | "multi-intent";

export type RouteEntryMode =
  "pre_router_voice" | "pre_router_ops" | "planner" | "state_query";

export interface PlannedTask {
  id: string;
  agent: SpecialistAgentName;
  label: string;
  instruction: string;
  thinkingLevel: ThinkingLevel;
  needsRag: boolean;
  readOnly?: boolean;
}

export interface AgentResult {
  taskId: string;
  agent: SpecialistAgentName;
  provider: string;
  model: string;
  thinkingLevel?: ThinkingLevel;
  rotationReason?: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  ok: boolean;
  reply: string;
  summary: string;
  data?: Record<string, unknown> & {
    actionChips?: ActionChip[];
  };
}

export interface RagTraceInfo {
  chunkCount: number;
  compressedTokens: number;
  sqlLatencyMs: number;
  query: string;
}

export interface SynthesizerTraceInfo {
  used: boolean;
  provider?: string;
  model?: string;
  latencyMs?: number;
  inputTokens?: number;
  outputTokens?: number;
}

export type ExecutionTracePhase =
  "thinking" | "routing" | "memory" | "tool" | "browser" | "synthesis";

export interface ExecutionTraceStep {
  stepId: string;
  phase: ExecutionTracePhase;
  title: string;
  detail?: string;
  status: "running" | "ok" | "warning" | "error";
  latencyMs?: number;
  summary?: string;
  thinkingChunks?: string[];
  metadata?: Record<string, unknown>;
}

export interface ExecutionTracePayload {
  steps: ExecutionTraceStep[];
  totalLatencyMs?: number;
  specialist?: string;
  provider?: string;
  model?: string;
}

export interface RouteTrace {
  mode: "auto";
  channel: JarvisChannel;
  entry: RouteEntryMode;
  routeClass?: TurnRouteClass;
  plan: Array<{
    id: string;
    agent: SpecialistAgentName;
    label: string;
    thinkingLevel: ThinkingLevel;
    needsRag: boolean;
  }>;
  agents: Array<{
    id: string;
    agent: SpecialistAgentName;
    provider: string;
    model: string;
    thinkingLevel?: ThinkingLevel;
    rotationReason?: string;
    latencyMs: number;
    ok: boolean;
    inputTokens: number;
    outputTokens: number;
  }>;
  rag?: RagTraceInfo | null;
  synthesizer?: SynthesizerTraceInfo;
  tts?: {
    provider: "murf" | "edge";
    voiceId: string;
  };
  sharedPrefixTokens?: number;
}

export interface GraphStreamHooks extends ToolLoopStreamHooks {
  onPlanCreated?: (payload: {
    entry: RouteEntryMode;
    tasks: Array<{
      id: string;
      agent: SpecialistAgentName;
      label: string;
      thinkingLevel: ThinkingLevel;
      needsRag: boolean;
    }>;
  }) => void;
  onAgentStart?: (payload: {
    id: string;
    agent: SpecialistAgentName;
    model: string;
    provider: string;
    thinkingLevel?: ThinkingLevel;
  }) => void;
  onAgentDone?: (payload: {
    id: string;
    agent: SpecialistAgentName;
    model: string;
    provider: string;
    thinkingLevel?: ThinkingLevel;
    latencyMs: number;
    ok: boolean;
  }) => void;
  onRagRetrieved?: (payload: {
    chunkCount: number;
    compressedTokens: number;
    sqlLatencyMs: number;
  }) => void;
}

export interface JarvisGraphRuntimeContext {
  prisma?: ProposalPrismaClient;
  hotContext?: HotJarvisTurnContext | null;
  pendingSlotRedis?: HotCacheRedisClient | null;
  pendingProposals?: JarvisProposalRecord[];
  resolvedKeys?: Partial<Record<LlmProviderName, string | null>>;
  firecrawlApiKey?: string | null;
  definedHabitNames: string[];
  maxParallelAgents: number;
  ragTopK: number;
  /** Optional Master Dossier override for database/Redis-free tests. */
  masterDossierOverride?: string | null;
  /** Compact phonetic candidates hint when Web Speech confidence < 0.90. */
  asrAlternativesHint?: string;
  signal?: AbortSignal;
  streamHooks?: GraphStreamHooks;
  // Injectable overrides for database/network-free unit tests
  createModelFn?: <TOutput = unknown>(
    profile: AgentModelProfile,
    options?: RoutedChatModelOptions<TOutput>,
  ) => Promise<RoutedChatModelResult<TOutput>>;
  plannerFn?: (input: {
    userInput: string;
    recentSummary: string;
    maxParallelAgents: number;
    pendingProposals?: JarvisProposalRecord[];
  }) => Promise<PlannedTask[]>;
  retrieveRagFn?: (input: {
    query: string;
    recentSummary: string;
    topK: number;
  }) => Promise<{
    compressedBlock: string;
    chunkCount: number;
    compressedTokens: number;
    sqlLatencyMs: number;
    rewrittenQuery: string;
  }>;
}

export const JarvisGraphState = Annotation.Root({
  userInput: Annotation<string>(),
  channel: Annotation<JarvisChannel>({
    reducer: (_curr, next) => next,
    default: () => "web",
  }),
  recentSummary: Annotation<string>({
    reducer: (_curr, next) => next,
    default: () => "",
  }),
  preRoutedEntry: Annotation<RouteEntryMode>({
    reducer: (_curr, next) => next,
    default: () => "planner",
  }),
  tasks: Annotation<PlannedTask[]>({
    reducer: (_curr, next) => next,
    default: () => [],
  }),
  activeTask: Annotation<PlannedTask | null>({
    reducer: (_curr, next) => next,
    default: () => null,
  }),
  agentResults: Annotation<AgentResult[]>({
    reducer: (curr, next) => [...curr, ...next],
    default: () => [],
  }),
  executedTools: Annotation<ExecutedToolRecord[]>({
    reducer: (curr, next) => [...curr, ...next],
    default: () => [],
  }),
  createdProposals: Annotation<JarvisProposalRecord[]>({
    reducer: (curr, next) => [...curr, ...next],
    default: () => [],
  }),
  mutatedDomains: Annotation<MutatedDomain[]>({
    reducer: (curr, next) => Array.from(new Set([...curr, ...next])),
    default: () => [],
  }),
  verifiedApprovalExecuted: Annotation<boolean>({
    reducer: (curr, next) => curr || next,
    default: () => false,
  }),
  pendingQuestion: Annotation<PendingQuestionPrompt | null>({
    reducer: (curr, next) => next ?? curr,
    default: () => null,
  }),
  ragInfo: Annotation<RagTraceInfo | null>({
    reducer: (curr, next) => next ?? curr,
    default: () => null,
  }),
  synthesizerMeta: Annotation<SynthesizerTraceInfo | null>({
    reducer: (_curr, next) => next,
    default: () => null,
  }),
  finalResponse: Annotation<string>({
    reducer: (_curr, next) => next,
    default: () => "",
  }),
});

export type JarvisGraphStateType = typeof JarvisGraphState.State;
export type JarvisGraphUpdateType = typeof JarvisGraphState.Update;
