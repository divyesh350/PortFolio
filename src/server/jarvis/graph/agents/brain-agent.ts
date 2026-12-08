/**
 * @file brain-agent.ts
 * @description Scoped BrainAgent specialist on Gemini 4 high (Groq 120B fallback).
 *              Queries active personal memory via Hybrid RAG (top 4 compressed chunks)
 *              and synthesizes persona revisions via `proposePersonaDiff`.
 *
 * @responsibilities
 * - Answer memory, preference, identity, and persona meta-prompting requests.
 * - Bind `proposePersonaDiff` from `tool-slice.ts` alongside `getProfile` (read-only).
 * - Inject top 4 Hybrid RAG memory chunks (`<= 450` tokens).
 *
 * @dependencies
 * - @langchain/core/runnables: RunnableConfig
 * - src/server/jarvis/persona-repository.ts: getActivePersona
 * - src/server/jarvis/graph/agents/shared.ts: executeSpecialistNode
 * - src/server/jarvis/graph/state.ts: JarvisGraphStateType
 *
 * @usedBy
 * - src/server/jarvis/graph/workflow.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import type { RunnableConfig } from "@langchain/core/runnables";
import { getActivePersona } from "../../persona-repository";
import { executeSpecialistNode, type SpecialistAgentConfig } from "./shared";
import type { JarvisGraphStateType } from "../state";

export const BRAIN_AGENT_CONFIG: SpecialistAgentConfig = {
  agentName: "BrainAgent",
  profile: "brain",
  allowedTools: ["proposePersonaDiff", "getProfile", "readSelfDossier"],
  defaultTopK: 4,
  includeMasterDossier: true,
  loadDomainContext: async (_state, _task, runtime) => {
    const persona =
      runtime.hotContext?.persona ??
      (await getActivePersona().catch(() => null));

    const summary = persona?.systemPrompt
      ? persona.systemPrompt.slice(0, 400).replace(/\s+/g, " ").trim()
      : "Default {{ASSISTANT_NAME}} persona";

    return `Active Persona: v${persona?.version ?? 1} — ${summary}${
      (persona?.systemPrompt.length ?? 0) > 400 ? "..." : ""
    }`;
  },
  buildSystemPrompt: ({
    state,
    domainContext,
    ragBlock,
    salutation = "Divyesh",
  }) =>
    `You are {{ASSISTANT_NAME}} BrainAgent managing ${salutation}'s long-term personal memory and persona configuration.
- Ground memory answers strictly in the active Hybrid RAG chunks below and the rolling summary.
- When asked to revise {{ASSISTANT_NAME}} persona, instructions, or tone, call \`proposePersonaDiff\` so a reviewable diff is generated without blindly overwriting active config.
- If a fact is missing from retrieved chunks and rolling summary, state honestly that it is not stored yet.

${domainContext}

Rolling Summary:
${state.recentSummary || "None"}

Hybrid RAG Memory (top 4, <= 450 tokens):
${ragBlock || "- No matching active memory chunks (>= 0.68 similarity)."}`,
};

export async function runBrainAgentNode(
  state: JarvisGraphStateType,
  config?: RunnableConfig,
) {
  return executeSpecialistNode(BRAIN_AGENT_CONFIG, state, config);
}
