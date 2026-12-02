/**
 * @file types.ts
 * @description Type definitions for JARVIS brain, LLM router, memory retrieval,
 *              and persona configuration.
 *
 * @responsibilities
 * - Define provider, tier, and candidate interfaces for multi-provider routing.
 * - Define request/response payload contracts for chat completions and embeddings.
 * - Define typed errors for graceful UI presentation.
 *
 * @dependencies
 * - None
 *
 * @usedBy
 * - src/server/jarvis/router-config.ts
 * - src/server/jarvis/circuit-breaker.ts
 * - src/server/jarvis/llm-router.ts
 * - src/server/jarvis/memory-repository.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

export type LlmTier = "fast" | "reasoning";

export type LlmProviderName = "groq" | "gemini" | "mistral" | "openrouter";

export interface LlmCandidate {
  provider: LlmProviderName;
  model: string;
  baseURL: string;
  apiKeyEnv: string;
}

export interface LlmToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface LlmMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_call_id?: string;
  tool_calls?: LlmToolCall[];
}

export interface LlmCompletionOptions {
  tier: LlmTier;
  messages: LlmMessage[];
  temperature?: number;
  maxTokens?: number;
  responseFormat?: { type: "json_object" | "text" };
  resolvedKeys?: Partial<Record<LlmProviderName, string | null>>;
  tools?: Array<{
    type: "function";
    function: {
      name: string;
      description?: string;
      parameters?: Record<string, unknown>;
    };
  }>;
  toolChoice?:
    | "none"
    | "auto"
    | "required"
    | { type: "function"; function: { name: string } };
}

export interface LlmCompletionResult {
  content: string;
  toolCalls?: LlmToolCall[];
  provider: LlmProviderName;
  model: string;
  tier: LlmTier;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
}

export interface MemoryChunk {
  id: string;
  content: string;
  category: string;
  distance?: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface MetaPromptProposal {
  systemPrompt: string;
  changeSummary: string;
}

export class LlmRouterError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "NO_PROVIDERS_AVAILABLE"
      | "ALL_CANDIDATES_FAILED"
      | "INVALID_RESPONSE"
      | "NO_WRITE_SAFE_MODEL",
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "LlmRouterError";
  }
}
