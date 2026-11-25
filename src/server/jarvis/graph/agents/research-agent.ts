/**
 * @file research-agent.ts
 * @description Scoped ResearchAgent specialist on Gemini 4 medium (Groq 120B fallback).
 *              Equipped exclusively with `webSearch` and `scrapeUrl` via Firecrawl MCP
 *              and strictly isolated from personal history or memory.
 */

import type { RunnableConfig } from "@langchain/core/runnables";
import { executeSpecialistNode, type SpecialistAgentConfig } from "./shared";
import type { JarvisGraphStateType } from "../state";

const RESEARCH_AGENT_CONFIG: SpecialistAgentConfig = {
  agentName: "ResearchAgent",
  profile: "research",
  allowedTools: ["webSearch", "scrapeUrl"],
  loadDomainContext: async () =>
    `Current Date: ${new Date().toISOString().slice(0, 10)}`,
  buildSystemPrompt: ({ domainContext }) =>
    `You are JARVIS ResearchAgent. Answer using live web search (\`webSearch\`) and webpage scraping (\`scrapeUrl\`) only.
- Cite concrete URLs, documentation details, and observed error/cache limitations accurately.
- Never assume or reference personal history.

${domainContext}`,
};

export async function runResearchAgentNode(
  state: JarvisGraphStateType,
  config?: RunnableConfig,
) {
  return executeSpecialistNode(RESEARCH_AGENT_CONFIG, state, config);
}
