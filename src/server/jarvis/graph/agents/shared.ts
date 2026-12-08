/**
 * @file shared.ts
 * @description Shared specialist agent execution engine for JARVIS v4 LangGraph nodes.
 *              Handles adaptive Hybrid RAG (when `needsRag`), scoped tool binding,
 *              bounded 4-hop tool execution, single-task SSE token streaming,
 *              and compact telemetry collection.
 *
 * @responsibilities
 * - Execute one `PlannedTask` against its assigned `AgentModelProfile` and `thinkingLevel`.
 * - Run query rewriting + `NeonHybridRetriever` only when `task.needsRag` is true.
 * - Stream tokens directly to SSE when `state.tasks.length === 1` (skipping Synthesizer).
 * - Run up to 4 bounded tool hops using `buildScopedAgentTools` and `dispatchTool`.
 * - Never leak personal context outside each specialist's scoped slice.
 *
 * @dependencies
 * - @langchain/core/messages: AIMessage, AIMessageChunk, BaseMessage, HumanMessage, SystemMessage, ToolMessage
 * - @langchain/core/utils/stream: concat
 * - src/server/jarvis/rag/hybrid-retriever.ts: NeonHybridRetriever
 * - src/server/jarvis/rag/query-rewriter.ts: rewriteSubtaskForRag
 * - src/server/jarvis/router/model-factory.ts: createRoutedChatModel, RoutedInvocationMeta
 * - src/server/jarvis/tool-orchestrator.ts: ExecutedToolRecord, ToolExecutionContext
 * - src/server/jarvis/graph/tool-slice.ts: buildScopedAgentTools
 *
 * @usedBy
 * - src/server/jarvis/graph/agents/voice-agent.ts
 * - src/server/jarvis/graph/agents/ops-agent.ts
 * - src/server/jarvis/graph/agents/finance-agent.ts
 * - src/server/jarvis/graph/agents/research-agent.ts
 * - src/server/jarvis/graph/agents/brain-agent.ts
 * - src/server/jarvis/graph/agents/strategy-agent.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import {
  AIMessage,
  AIMessageChunk,
  type BaseMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
} from "@langchain/core/messages";
import type { RunnableConfig } from "@langchain/core/runnables";
import { concat } from "@langchain/core/utils/stream";
import {
  formatAssistantIdentityPromptBlock,
  formatUserSalutationPromptBlock,
  interpolateAssistantName,
  resolveAssistantName,
  resolveUserSalutation,
  ZERO_INTERNAL_ID_PROMPT_RULE,
} from "../../default-persona";
import {
  formatCompiledDossierPromptBlock,
  getCachedMasterDossier,
} from "../../rag/dossier-cache";
import { NeonHybridRetriever } from "../../rag/hybrid-retriever";
import { rewriteSubtaskForRag } from "../../rag/query-rewriter";
import {
  formatLearnedRulesPromptBlock,
  formatNegativeFeedbackPromptBlock,
  getRecentNegativeFeedback,
  normalizeSpecialistAgentName,
} from "../../feedback-service";
import {
  type AgentModelProfile,
  createRoutedChatModel,
  EmptyCandidateOutputError,
  isReadOnlyFreeModel,
  isWriteSafeModel,
  NoWriteSafeModelError,
  type RoutedInvocationMeta,
} from "../../router/model-factory";
import { estimateRequestTokens } from "../../router/quota-rotator";
import { toUserFacingError } from "../../user-facing-error";
import { formatOperatingConstitutionBlock } from "../../training/constitution";
import { formatExemplarsPromptBlock } from "../../training/exemplar-retriever";
import { recordTurnFailure } from "../../training/failures-service";
import { formatSpecialistPlaybookBlock } from "../../training/playbooks";
import {
  classifyErrorKind,
  recordApiUsage,
  scheduleBackgroundTask,
} from "../../usage-log";
import type { MutatedDomain } from "../../proposal-repository";
import type {
  ExecutedToolRecord,
  ToolExecutionContext,
} from "../../tool-orchestrator";
import {
  buildReadToolDigest,
  isBareCompletedReply,
} from "../tool-result-digest";
import { buildScopedAgentTools, isWriteToolName } from "../tool-slice";
import type {
  AgentResult,
  JarvisGraphRuntimeContext,
  JarvisGraphStateType,
  JarvisGraphUpdateType,
  PlannedTask,
  RagTraceInfo,
  SpecialistAgentName,
} from "../state";

const MAX_TOOL_HOPS = 4;

export interface SpecialistAgentConfig {
  agentName: SpecialistAgentName;
  profile: AgentModelProfile;
  allowedTools: readonly string[];
  selectToolsForTask?: (
    task: PlannedTask,
    allAllowedTools: readonly string[],
  ) => readonly string[];
  defaultTopK?: number;
  includeMasterDossier?: boolean;
  buildSystemPrompt: (ctx: {
    state: JarvisGraphStateType;
    task: PlannedTask;
    runtime: JarvisGraphRuntimeContext;
    ragBlock: string;
    domainContext: string;
    salutation?: string;
    assistantName?: string;
  }) => string;
  loadDomainContext: (
    state: JarvisGraphStateType,
    task: PlannedTask,
    runtime: JarvisGraphRuntimeContext,
  ) => Promise<string>;
}

function extractMessageText(msg: unknown): string {
  if (!msg || typeof msg !== "object") return "";
  const content = (msg as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) {
          return String((part as { text?: unknown }).text ?? "");
        }
        return "";
      })
      .join("");
  }
  return "";
}

function getRuntimeFromConfig(
  config?: RunnableConfig,
): JarvisGraphRuntimeContext {
  const ctx = (config?.configurable as { ctx?: JarvisGraphRuntimeContext })
    ?.ctx;
  if (!ctx) {
    throw new Error("JarvisGraphRuntimeContext is missing in configurable.ctx");
  }
  return ctx;
}

function extractNormalizedToolCalls(aiMsg: AIMessage): Array<{
  id?: string;
  name: string;
  args: Record<string, unknown>;
}> {
  if (Array.isArray(aiMsg.tool_calls) && aiMsg.tool_calls.length > 0) {
    return aiMsg.tool_calls.map((tc) => ({
      id: tc.id,
      name: tc.name,
      args: (tc.args ?? {}) as Record<string, unknown>,
    }));
  }

  const rawToolCalls = (
    aiMsg.additional_kwargs as
      | {
          tool_calls?: Array<{
            id?: unknown;
            name?: unknown;
            args?: unknown;
            function?: { name?: unknown; arguments?: unknown };
          }>;
        }
      | undefined
  )?.tool_calls;

  if (!Array.isArray(rawToolCalls) || rawToolCalls.length === 0) {
    return [];
  }

  const normalized: Array<{
    id?: string;
    name: string;
    args: Record<string, unknown>;
  }> = [];

  for (const raw of rawToolCalls) {
    const name =
      typeof raw.function?.name === "string"
        ? raw.function.name
        : typeof raw.name === "string"
          ? raw.name
          : "";
    if (!name) continue;

    let args: Record<string, unknown> = {};
    if (typeof raw.function?.arguments === "string") {
      try {
        const parsed = JSON.parse(raw.function.arguments);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          args = parsed as Record<string, unknown>;
        }
      } catch {
        args = {};
      }
    } else if (raw.args && typeof raw.args === "object") {
      args = raw.args as Record<string, unknown>;
    }

    normalized.push({
      id: typeof raw.id === "string" ? raw.id : undefined,
      name,
      args,
    });
  }

  return normalized;
}

/**
 * Executes a scoped specialist agent node inside the LangGraph StateGraph.
 */
export async function executeSpecialistNode(
  spec: SpecialistAgentConfig,
  state: JarvisGraphStateType,
  config?: RunnableConfig,
): Promise<JarvisGraphUpdateType> {
  const runtime = getRuntimeFromConfig(config);
  const task: PlannedTask = state.activeTask ?? {
    id: `task_${spec.agentName.toLowerCase()}`,
    agent: spec.agentName,
    label: spec.agentName,
    instruction: state.userInput,
    thinkingLevel: "low",
    needsRag:
      spec.agentName === "BrainAgent" || spec.agentName === "StrategyAgent",
  };

  const isSingleTask = state.tasks.length <= 1;
  const shouldStreamTokens =
    isSingleTask && Boolean(runtime.streamHooks?.onToken);
  const startTime = performance.now();

  let ragBlock = "";
  let ragInfo: RagTraceInfo | null = null;

  if (task.needsRag) {
    const topK = Math.max(1, spec.defaultTopK ?? runtime.ragTopK ?? 4);
    try {
      if (runtime.retrieveRagFn) {
        const res = await runtime.retrieveRagFn({
          query: task.instruction,
          recentSummary: state.recentSummary,
          topK,
        });
        ragBlock = res.compressedBlock;
        ragInfo = {
          chunkCount: res.chunkCount,
          compressedTokens: res.compressedTokens,
          sqlLatencyMs: res.sqlLatencyMs,
          query: res.rewrittenQuery,
        };
      } else {
        const rewritten = await rewriteSubtaskForRag(task.instruction, {
          recentSummary: state.recentSummary,
          resolvedKeys: runtime.resolvedKeys,
        });
        const retriever = new NeonHybridRetriever({
          topK,
          category: rewritten.category,
        });
        const stats = await retriever.retrieveWithStats(
          rewritten.standaloneQuery || task.instruction,
        );
        ragBlock = stats.compressedBlock;
        ragInfo = {
          chunkCount: stats.chunkCount,
          compressedTokens: stats.compressedTokens,
          sqlLatencyMs: stats.sqlLatencyMs,
          query: rewritten.standaloneQuery,
        };
      }

      runtime.streamHooks?.onRagRetrieved?.({
        chunkCount: ragInfo.chunkCount,
        compressedTokens: ragInfo.compressedTokens,
        sqlLatencyMs: ragInfo.sqlLatencyMs,
      });
    } catch {
      ragBlock = "";
    }
  }

  const domainContext = await spec
    .loadDomainContext(state, task, runtime)
    .catch(() => "");

  const toolCtx: ToolExecutionContext = {
    hasUserAnswer: true,
    channel: state.channel,
    prisma: runtime.prisma,
    hotContext: runtime.hotContext,
    pendingSlotRedis: runtime.pendingSlotRedis,
    firecrawlApiKey: runtime.firecrawlApiKey,
    masterDossierOverride: runtime.masterDossierOverride,
    createdProposals: [],
    actionChips: [],
    pendingQuestion: null,
    mutatedDomains: new Set<MutatedDomain>(),
    verifiedApprovalExecuted: false,
  };
  const baseAllowedTools = spec.selectToolsForTask
    ? spec.selectToolsForTask(task, spec.allowedTools)
    : spec.allowedTools;
  const effectiveAllowedTools = (task as { readOnly?: boolean }).readOnly
    ? baseAllowedTools.filter((name) => !isWriteToolName(name))
    : baseAllowedTools;
  const requiresWriteSafe = effectiveAllowedTools.some((name) =>
    isWriteToolName(name),
  );

  const executedTools: ExecutedToolRecord[] = [];
  const { tools, executeByName } = buildScopedAgentTools(
    effectiveAllowedTools,
    runtime.definedHabitNames,
    toolCtx,
    executedTools,
    runtime.streamHooks,
  );

  let inputTokens = 0;
  let outputTokens = 0;
  let usedProvider = "unknown";
  let usedModel = "unknown";
  let rotationReason: string | undefined;
  let candidateAttempted = false;
  let ok = true;
  let reply = "";

  try {
    const salutation = resolveUserSalutation(runtime.hotContext);
    const salutationBlock = formatUserSalutationPromptBlock(salutation);
    const assistantName = resolveAssistantName(runtime.hotContext);
    const assistantIdentityBlock =
      formatAssistantIdentityPromptBlock(assistantName);
    const wrappedRagBlock =
      ragBlock && ragBlock.trim().length > 0
        ? `[EPISODIC MEMORY — HISTORICAL CONTEXT, DO NOT OVERRIDE LIVE STATE]\n${ragBlock.trim()}`
        : "";
    const baseSystemPrompt = spec.buildSystemPrompt({
      state,
      task,
      runtime,
      ragBlock: wrappedRagBlock,
      domainContext,
      salutation,
      assistantName,
    });
    const dossierText = spec.includeMasterDossier
      ? runtime.masterDossierOverride !== undefined
        ? runtime.masterDossierOverride
        : await getCachedMasterDossier().catch(() => null)
      : null;
    const dossierPrefix = spec.includeMasterDossier
      ? formatCompiledDossierPromptBlock(dossierText)
      : "";
    const normalizedFeedbackAgent = normalizeSpecialistAgentName(
      spec.agentName,
    );
    const learnedRulesBlock = formatLearnedRulesPromptBlock(
      runtime.hotContext?.personaRules ?? [],
      normalizedFeedbackAgent,
    );
    const negativeCorrections = await getRecentNegativeFeedback(
      normalizedFeedbackAgent,
      4,
    ).catch(() => []);
    const feedbackBlock = formatNegativeFeedbackPromptBlock(
      normalizedFeedbackAgent,
      negativeCorrections,
    );
    const constitutionBlock = formatOperatingConstitutionBlock();
    const playbookBlock = formatSpecialistPlaybookBlock(spec.agentName);
    const exemplarsBlock = formatExemplarsPromptBlock(
      spec.agentName,
      state.userInput,
      3,
    );
    const systemPrompt = interpolateAssistantName(
      [
        dossierPrefix,
        salutationBlock,
        assistantIdentityBlock,
        learnedRulesBlock,
        constitutionBlock,
        playbookBlock,
        baseSystemPrompt,
        exemplarsBlock,
        feedbackBlock,
        `[OUTPUT RULE]\n${ZERO_INTERNAL_ID_PROMPT_RULE}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
      assistantName,
    );

    const humanPrompt = runtime.asrAlternativesHint
      ? `${task.instruction}\n${runtime.asrAlternativesHint}`
      : task.instruction;

    const messages: BaseMessage[] = [
      new SystemMessage(systemPrompt),
      new HumanMessage(humanPrompt),
    ];

    const estimatedInputTokens = estimateRequestTokens(
      messages,
      tools.length > 0 ? tools : undefined,
    );

    const createModel = runtime.createModelFn ?? createRoutedChatModel;
    const attemptedEmptyCandidates = new Set<string>();
    const makeOnMeta = () => (meta: RoutedInvocationMeta) => {
      usedProvider = meta.provider;
      usedModel = meta.model;
      if (meta.rotationReason) {
        rotationReason = meta.rotationReason;
      }
      inputTokens += meta.inputTokens;
      outputTokens += meta.outputTokens;
    };

    const { model: initialModel, primaryCandidate } =
      await createModel<AIMessage>(spec.profile, {
        agentName: spec.agentName,
        resolvedKeys: runtime.resolvedKeys,
        cooldownMap: runtime.hotContext?.cooldownMap,
        quotaMap: runtime.hotContext?.quotaMap,
        estimatedInputTokens,
        tools: tools.length > 0 ? tools : undefined,
        thinkingLevelOverride: task.thinkingLevel,
        streaming: shouldStreamTokens,
        requireWriteSafe: requiresWriteSafe,
        excludeCandidates: attemptedEmptyCandidates,
        onMeta: makeOnMeta(),
      });

    let activeModel = initialModel;
    candidateAttempted = true;
    usedProvider = primaryCandidate.provider;
    usedModel = primaryCandidate.model;

    runtime.streamHooks?.onAgentStart?.({
      id: task.id,
      agent: spec.agentName,
      model: usedModel,
      provider: usedProvider,
      thinkingLevel: task.thinkingLevel,
    });

    for (let hop = 0; hop < MAX_TOOL_HOPS; hop++) {
      // On multi-hop turns using the production router, re-evaluate quota & load balance
      // per hop so JARVIS rotates across idle/lighter providers as tokens accumulate.
      if (hop > 0 && !runtime.createModelFn) {
        const hopEstimate = estimateRequestTokens(
          messages,
          tools.length > 0 ? tools : undefined,
        );
        const hopRouted = await createModel<AIMessage>(spec.profile, {
          agentName: spec.agentName,
          resolvedKeys: runtime.resolvedKeys,
          cooldownMap: runtime.hotContext?.cooldownMap,
          quotaMap: runtime.hotContext?.quotaMap,
          estimatedInputTokens: hopEstimate,
          tools: tools.length > 0 ? tools : undefined,
          thinkingLevelOverride: task.thinkingLevel,
          streaming: shouldStreamTokens,
          requireWriteSafe: requiresWriteSafe,
          excludeCandidates: attemptedEmptyCandidates,
          onMeta: makeOnMeta(),
        });
        activeModel = hopRouted.model;
      }

      let aiMsg: AIMessage;
      try {
        if (shouldStreamTokens) {
          const stream = await activeModel.stream(messages, {
            signal: runtime.signal,
          });
          let mergedChunk: AIMessageChunk | undefined;
          for await (const chunk of stream) {
            const asChunk = chunk as unknown as AIMessageChunk;
            mergedChunk = mergedChunk ? concat(mergedChunk, asChunk) : asChunk;
            const delta = extractMessageText(asChunk);
            const hasToolChunks =
              Array.isArray(asChunk.tool_call_chunks) &&
              asChunk.tool_call_chunks.length > 0;
            if (delta && !hasToolChunks) {
              runtime.streamHooks?.onToken?.(delta);
            }
          }
          aiMsg =
            mergedChunk ??
            new AIMessage({
              content: "",
            });
        } else {
          aiMsg = await activeModel.invoke(messages, {
            signal: runtime.signal,
          });
        }
      } catch (hopErr) {
        if (
          hopErr instanceof EmptyCandidateOutputError &&
          executedTools.length === 0
        ) {
          attemptedEmptyCandidates.add(`${usedProvider}:${usedModel}`);
          reply = "";
          break;
        }
        throw hopErr;
      }

      const toolCalls = extractNormalizedToolCalls(aiMsg);
      if (toolCalls.length === 0 || tools.length === 0) {
        reply = extractMessageText(aiMsg).trim();
        if (!reply && executedTools.length === 0) {
          attemptedEmptyCandidates.add(`${usedProvider}:${usedModel}`);
        }
        break;
      }

      const normalizedAiMsg =
        Array.isArray(aiMsg.tool_calls) && aiMsg.tool_calls.length > 0
          ? aiMsg
          : new AIMessage({
              content: aiMsg.content,
              tool_calls: toolCalls.map((tc, idx) => ({
                id: tc.id || `call_${hop}_${idx}`,
                name: tc.name,
                args: tc.args,
                type: "tool_call" as const,
              })),
              additional_kwargs: aiMsg.additional_kwargs,
              response_metadata: aiMsg.response_metadata,
            });
      messages.push(normalizedAiMsg);

      for (let i = 0; i < toolCalls.length; i++) {
        const tc = toolCalls[i]!;
        const modelIdentity = {
          provider: usedProvider as RoutedInvocationMeta["provider"],
          model: usedModel,
        };
        const isBlockedWrite =
          isWriteToolName(tc.name) &&
          (isReadOnlyFreeModel(modelIdentity) ||
            (!runtime.createModelFn && !isWriteSafeModel(modelIdentity)));

        let result: unknown;
        if (isBlockedWrite) {
          result = {
            error: `Write tool "${tc.name}" is blocked for non-write-safe model "${usedModel}".`,
            blockedByWriteSafe: true,
          };
          runtime.streamHooks?.onToolStart?.(tc.name);
          runtime.streamHooks?.onToolDone?.(tc.name, 0, false);
          executedTools.push({
            name: tc.name,
            args: tc.args,
            result,
            latencyMs: 0,
          });
        } else {
          result = await executeByName(tc.name, tc.args);
        }

        messages.push(
          new ToolMessage({
            content: JSON.stringify(result),
            tool_call_id: tc.id || `call_${hop}_${i}`,
            name: tc.name,
          }),
        );
      }

      if (toolCtx.pendingQuestion) {
        reply =
          extractMessageText(aiMsg).trim() || toolCtx.pendingQuestion.question;
        break;
      }

      // Final hop fallback if tool calls hit the 4-hop cap without a prose wrap-up
      if (hop === MAX_TOOL_HOPS - 1) {
        try {
          const wrapUpModel = !runtime.createModelFn
            ? (
                await createModel<AIMessage>(spec.profile, {
                  agentName: spec.agentName,
                  resolvedKeys: runtime.resolvedKeys,
                  cooldownMap: runtime.hotContext?.cooldownMap,
                  quotaMap: runtime.hotContext?.quotaMap,
                  estimatedInputTokens: estimateRequestTokens(messages),
                  requireWriteSafe: false,
                  streaming: false,
                  excludeCandidates: attemptedEmptyCandidates,
                  onMeta: makeOnMeta(),
                })
              ).model
            : activeModel;
          const wrapUp = await wrapUpModel.invoke(messages, {
            signal: runtime.signal,
          });
          reply = extractMessageText(wrapUp).trim();
          if (shouldStreamTokens && reply) {
            runtime.streamHooks?.onToken?.(reply);
          }
        } catch {
          // Non-fatal; proseModel & buildReadToolDigest below will synthesize final prose.
        }
      }
    }

    if (executedTools.length > 0 && isBareCompletedReply(reply)) {
      try {
        const { model: proseModel } = await createModel<AIMessage>(
          spec.profile,
          {
            agentName: spec.agentName,
            resolvedKeys: runtime.resolvedKeys,
            cooldownMap: runtime.hotContext?.cooldownMap,
            quotaMap: runtime.hotContext?.quotaMap,
            estimatedInputTokens: estimateRequestTokens(messages),
            thinkingLevelOverride: requiresWriteSafe ? undefined : "low",
            requireWriteSafe: false,
            streaming: false,
            excludeCandidates: attemptedEmptyCandidates,
            onMeta: makeOnMeta(),
          },
        );
        const synthesis = await proseModel.invoke(
          [
            ...messages,
            new HumanMessage(
              `Using the tool results above, answer the user in clear natural language with concrete lists (times, titles, names, URLs). Never reply with only "Completed." User request: ${humanPrompt}`,
            ),
          ],
          { signal: runtime.signal },
        );
        const synthesized = extractMessageText(synthesis).trim();
        if (synthesized && !isBareCompletedReply(synthesized)) {
          reply = synthesized;
          if (shouldStreamTokens) {
            runtime.streamHooks?.onToken?.(reply);
          }
        }
      } catch {
        // Non-fatal; digest fallback below
      }
    }

    if (executedTools.length > 0 && isBareCompletedReply(reply)) {
      const digest = buildReadToolDigest(executedTools, {
        channel: state.channel,
      });
      if (digest) {
        reply = digest;
        if (shouldStreamTokens) {
          runtime.streamHooks?.onToken?.(reply);
        }
      }
    }

    // Empty-output recovery: if a streaming/thinking model exited with 0 text and 0 tool calls,
    // rotate away from the failed candidate and retry once non-streaming before raising an error.
    if (!reply.trim() && executedTools.length === 0) {
      const { model: retryModel, primaryCandidate: retryCandidate } =
        await createModel<AIMessage>(spec.profile, {
          agentName: spec.agentName,
          resolvedKeys: runtime.resolvedKeys,
          cooldownMap: runtime.hotContext?.cooldownMap,
          quotaMap: runtime.hotContext?.quotaMap,
          estimatedInputTokens: estimateRequestTokens(messages),
          thinkingLevelOverride: requiresWriteSafe ? undefined : "low",
          requireWriteSafe: requiresWriteSafe,
          streaming: false,
          excludeCandidates: attemptedEmptyCandidates,
          onMeta: makeOnMeta(),
        });
      usedProvider = retryCandidate.provider;
      usedModel = retryCandidate.model;
      const retryMsg = await retryModel.invoke(
        [
          ...messages,
          new HumanMessage(
            `Respond directly to the user in clear, helpful plain text: ${humanPrompt}`,
          ),
        ],
        { signal: runtime.signal },
      );
      const recovered = extractMessageText(retryMsg).trim();
      if (recovered) {
        reply = recovered;
        if (shouldStreamTokens) {
          runtime.streamHooks?.onToken?.(reply);
        }
      } else {
        throw new Error("AI model returned an empty response.");
      }
    }
  } catch (err) {
    ok = false;
    const mutated =
      toolCtx.mutatedDomains.size > 0 ||
      toolCtx.createdProposals.length > 0 ||
      toolCtx.verifiedApprovalExecuted;
    const safeError = toUserFacingError({
      err,
      mutated,
      retryPrompt: state.userInput,
      channel: state.channel,
    });
    const isPreCandidateRouterFailure =
      !candidateAttempted ||
      err instanceof NoWriteSafeModelError ||
      (err instanceof Error && err.name === "LlmRouterError");
    if (isPreCandidateRouterFailure && !runtime.createModelFn) {
      const errStatus =
        typeof (err as { statusCode?: unknown; status?: unknown })
          ?.statusCode === "number"
          ? (err as { statusCode: number }).statusCode
          : typeof (err as { status?: unknown })?.status === "number"
            ? (err as { status: number }).status
            : 503;
      recordApiUsage({
        surface: "chat",
        operation: "completion",
        provider: usedProvider === "unknown" ? "jarvis-router" : usedProvider,
        model: usedModel === "unknown" ? spec.profile : usedModel,
        tier: spec.profile,
        agentName: spec.agentName,
        latencyMs: Math.round(performance.now() - startTime),
        statusCode: errStatus,
        errorKind: classifyErrorKind(err, errStatus),
        errorMessage: (err instanceof Error ? err.message : String(err)).slice(
          0,
          180,
        ),
      });
    }
    scheduleBackgroundTask(
      recordTurnFailure({
        channel: state.channel,
        userInput: state.userInput,
        assistantReply: safeError.text,
        routeClass: state.preRoutedEntry ?? null,
        agentName: spec.agentName,
        provider: usedProvider,
        model: usedModel,
        errorKind: safeError.errorKind,
        errorMessage: err instanceof Error ? err.message : String(err),
        toolReceiptsJson: executedTools,
      }),
    );
    reply = safeError.text;
    if (safeError.retryChip) {
      toolCtx.actionChips = [
        ...(toolCtx.actionChips ?? []),
        safeError.retryChip,
      ];
    }
    if (shouldStreamTokens) {
      runtime.streamHooks?.onToken?.(reply);
    }
  }

  const latencyMs = Math.round(performance.now() - startTime);

  runtime.streamHooks?.onAgentDone?.({
    id: task.id,
    agent: spec.agentName,
    model: usedModel,
    provider: usedProvider,
    thinkingLevel: task.thinkingLevel,
    latencyMs,
    ok,
  });

  const agentResult: AgentResult = {
    taskId: task.id,
    agent: spec.agentName,
    provider: usedProvider,
    model: usedModel,
    thinkingLevel: task.thinkingLevel,
    ...(rotationReason ? { rotationReason } : {}),
    latencyMs,
    inputTokens,
    outputTokens,
    ok,
    reply,
    summary: reply.slice(0, 260),
    ...(executedTools.length > 0 ||
    toolCtx.createdProposals.length > 0 ||
    (toolCtx.actionChips?.length ?? 0) > 0
      ? {
          data: {
            tools: executedTools.map((t) => ({
              name: t.name,
              result: t.result,
            })),
            proposalsCreated: toolCtx.createdProposals.map((p) => p.summary),
            ...(toolCtx.actionChips && toolCtx.actionChips.length > 0
              ? { actionChips: toolCtx.actionChips }
              : {}),
          },
        }
      : {}),
  };

  return {
    agentResults: [agentResult],
    executedTools,
    createdProposals: toolCtx.createdProposals,
    mutatedDomains: Array.from(toolCtx.mutatedDomains),
    verifiedApprovalExecuted: toolCtx.verifiedApprovalExecuted,
    pendingQuestion: toolCtx.pendingQuestion,
    ...(ragInfo ? { ragInfo } : {}),
    ...(isSingleTask ? { finalResponse: reply } : {}),
  };
}
