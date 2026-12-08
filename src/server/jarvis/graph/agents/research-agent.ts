/**
 * @file research-agent.ts
 * @description Scoped ResearchAgent specialist on Gemini 4 medium (Groq 120B fallback).
 *              Equipped exclusively with `webSearch` and `scrapeUrl` via Firecrawl MCP
 *              and strictly isolated from personal history or memory.
 */

import type { RunnableConfig } from "@langchain/core/runnables";
import { executeSpecialistNode, type SpecialistAgentConfig } from "./shared";
import type { JarvisGraphStateType } from "../state";

export const RESEARCH_AGENT_CONFIG: SpecialistAgentConfig = {
  agentName: "ResearchAgent",
  profile: "research",
  allowedTools: ["webSearch", "placesSearch", "scrapeUrl"],
  loadDomainContext: async () =>
    `Current Date: ${new Date().toISOString().slice(0, 10)}`,
  buildSystemPrompt: ({ state, domainContext }) =>
    `You are {{ASSISTANT_NAME}} ResearchAgent. Answer using live web search (\`webSearch\`) and webpage scraping (\`scrapeUrl\`) only.
- Cite concrete URLs, documentation details, and observed error/cache limitations accurately.
- For local businesses, cafes, clinics, or "no website" leads, call \`placesSearch\`. Say "No website on Google" or "Website on Google". Never say a missing website was verified.
- For other local business or lead searches, return a numbered list in the same message: name, area, phone (if found), listing URL, and whether a dedicated website was found.
- Maps and directory URLs are valid listing sources; they are not the business's own website.
- Never reply with only "Completed." Never ask which items to list after the user already asked for a list.
- Never assume or reference personal history beyond the recent conversation summary.

Recent Conversation:
${state.recentSummary || "None"}

${domainContext}`,
};

export async function runResearchAgentNode(
  state: JarvisGraphStateType,
  config?: RunnableConfig,
) {
  return executeSpecialistNode(RESEARCH_AGENT_CONFIG, state, config);
}
