/**
 * @file synthesizer.ts
 * @description Merges compact specialist JSON results when `tasks.length > 1`,
 *              streaming the cohesive final reply to SSE. Skipped completely on 1-task turns.
 *
 * @responsibilities
 * - Combine multi-agent outcomes accurately without inventing numbers or unverified approvals.
 * - Stream merged response tokens directly to `streamHooks.onToken`.
 * - Fall back cleanly to deterministic summary concatenation if all synthesis models fail.
 *
 * @dependencies
 * - @langchain/core/messages: AIMessageChunk, HumanMessage, SystemMessage
 * - src/server/jarvis/router/model-factory.ts: createRoutedChatModel, RoutedInvocationMeta
 * - src/server/jarvis/graph/state.ts: AgentResult, JarvisGraphRuntimeContext, SynthesizerTraceInfo
 *
 * @usedBy
 * - src/server/jarvis/graph/workflow.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import {
  AIMessageChunk,
  HumanMessage,
  SystemMessage,
} from "@langchain/core/messages";
import {
  formatAssistantIdentityDirective,
  interpolateAssistantName,
  resolveAssistantName,
  resolveUserSalutation,
  ZERO_INTERNAL_ID_PROMPT_RULE,
} from "../default-persona";
import {
  createRoutedChatModel,
  type RoutedInvocationMeta,
} from "../router/model-factory";
import type {
  AgentResult,
  JarvisGraphRuntimeContext,
  SynthesizerTraceInfo,
} from "./state";

function extractChunkText(chunk: unknown): string {
  if (!chunk || typeof chunk !== "object") return "";
  const content = (chunk as { content?: unknown }).content;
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

/**
 * Synthesizes multiple parallel specialist outputs into one crisp executive response.
 */
export async function synthesizeAgentResults(
  userInput: string,
  agentResults: AgentResult[],
  ctx: JarvisGraphRuntimeContext,
): Promise<{ finalResponse: string; synthesizerMeta: SynthesizerTraceInfo }> {
  const compactPayload = agentResults.map((r) => ({
    agent: r.agent,
    ok: r.ok,
    summary: r.summary,
    reply: r.reply,
    ...(r.data ? { data: r.data } : {}),
  }));

  const startTime = performance.now();
  let capturedMeta: RoutedInvocationMeta | null = null;

  try {
    const createModel = ctx.createModelFn ?? createRoutedChatModel;
    const { model, primaryCandidate } = await createModel<AIMessageChunk>(
      "ops",
      {
        agentName: "synthesizer",
        resolvedKeys: ctx.resolvedKeys,
        cooldownMap: ctx.hotContext?.cooldownMap,
        maxTokens: 350,
        temperature: 0.2,
        streaming: true,
        onMeta: (meta) => {
          capturedMeta = meta;
        },
      },
    );

    const salutation = resolveUserSalutation(ctx.hotContext);
    const assistantName = resolveAssistantName(ctx.hotContext);
    const identityDirective = formatAssistantIdentityDirective(assistantName);
    const messages = [
      new SystemMessage(
        interpolateAssistantName(
          `${identityDirective}

You are {{ASSISTANT_NAME}} synthesizing completed specialist outputs into one concise, executive reply for ${salutation}.
RULES:
- Preserve exact numbers, rupee amounts, habit names, and URLs reported by the specialists.
- Finance proposals are PENDING APPROVAL — state clearly that they are queued for approval and NOT yet written to the ledger unless executeProposal succeeded.
- Do not repeat tool boilerplate; be crisp and structured.
- ${ZERO_INTERNAL_ID_PROMPT_RULE}`,
          assistantName,
        ),
      ),
      new HumanMessage(
        `User request: ${userInput}\n\nSpecialist results JSON:\n${JSON.stringify(compactPayload)}`,
      ),
    ];

    const stream = await model.stream(messages, { signal: ctx.signal });
    let merged = "";
    for await (const chunk of stream) {
      const delta = extractChunkText(chunk);
      if (delta) {
        merged += delta;
        ctx.streamHooks?.onToken?.(delta);
      }
    }

    const finalText =
      merged.trim() || agentResults.map((r) => r.reply).join("\n\n");
    const metaSnap = capturedMeta as RoutedInvocationMeta | null;

    return {
      finalResponse: finalText,
      synthesizerMeta: {
        used: true,
        provider: metaSnap?.provider ?? primaryCandidate.provider,
        model: metaSnap?.model ?? primaryCandidate.model,
        latencyMs:
          metaSnap?.latencyMs ?? Math.round(performance.now() - startTime),
        inputTokens: metaSnap?.inputTokens ?? 0,
        outputTokens: metaSnap?.outputTokens ?? 0,
      },
    };
  } catch {
    const fallback = agentResults
      .map((r) => r.reply || r.summary)
      .filter(Boolean)
      .join("\n\n");
    if (fallback) {
      ctx.streamHooks?.onToken?.(fallback);
    }
    return {
      finalResponse: fallback || "Completed requested actions.",
      synthesizerMeta: {
        used: true,
        provider: "fallback",
        model: "deterministic-merge",
        latencyMs: Math.round(performance.now() - startTime),
        inputTokens: 0,
        outputTokens: 0,
      },
    };
  }
}
