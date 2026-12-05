/**
 * @file redaction.ts
 * @description Outbound secret redaction filter for LLM prompts and user input.
 *              Guarantees API keys, bearer tokens, passwords, and OTP codes
 *              are sanitized before any external network dispatch.
 *
 * @responsibilities
 * - Sanitize API keys from major providers (OpenAI, Groq, Gemini, Anthropic, GitHub).
 * - Sanitize Bearer tokens and authorization headers.
 * - Sanitize generic API key/secret assignments and OTP codes.
 * - Provide message-array sanitizer for chat completions.
 *
 * @dependencies
 * - src/server/jarvis/types.ts
 *
 * @usedBy
 * - src/server/jarvis/llm-router.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import type { LlmMessage } from "./types";

const REDACTION_PATTERNS: Array<{
  regex: RegExp;
  replacement: string | ((...args: string[]) => string);
}> = [
  // 1. Authorization: Bearer <token>
  {
    regex: /Bearer\s+[a-zA-Z0-9_\-\.]{15,}/gi,
    replacement: "Bearer [REDACTED_TOKEN]",
  },

  // 2. Provider API Keys
  // OpenAI & OpenRouter: sk-..., sk-or-v1-...
  {
    regex: /\bsk-(?:or-v1-)?[a-zA-Z0-9_\-]{20,}\b/g,
    replacement: "[REDACTED_API_KEY]",
  },
  // Groq API keys: gsk_...
  {
    regex: /\bgsk_[a-zA-Z0-9]{20,}\b/g,
    replacement: "[REDACTED_API_KEY]",
  },
  // Google / Gemini API keys: AIzaSy...
  {
    regex: /\bAIzaSy[a-zA-Z0-9_\-]{25,50}\b/g,
    replacement: "[REDACTED_API_KEY]",
  },
  // Anthropic API keys: sk-ant-...
  {
    regex: /\bsk-ant-[a-zA-Z0-9_\-]{20,}\b/g,
    replacement: "[REDACTED_API_KEY]",
  },
  // GitHub Tokens: ghp_..., github_pat_...
  {
    regex: /\b(?:ghp_[a-zA-Z0-9]{36}|github_pat_[a-zA-Z0-9_]{50,})\b/g,
    replacement: "[REDACTED_API_KEY]",
  },

  // 3. Key-Value Secret Assignments
  {
    regex:
      /(api[_-]?key|secret[_-]?key|auth[_-]?token|access[_-]?token|password)[\s:=]+(['"]?)([a-zA-Z0-9_\-\.]{16,})\2/gi,
    replacement: "$1: [REDACTED_SECRET]",
  },

  // 4. OTP / Verification codes
  {
    regex:
      /(otp|one[ -]?time[ -]?password|verification[ -]?code|auth[ -]?code)[\s:=]+(['"]?)([0-9]{4,8})\2/gi,
    replacement: "$1: [REDACTED_OTP]",
  },
  {
    regex: /\b(code\s+is\s+|otp\s+is\s+)([0-9]{4,8})\b/gi,
    replacement: "$1[REDACTED_OTP]",
  },
  {
    regex:
      /https?:\/\/[^\s)'"]*(?:browserless\.io|onkernel\.com|kernel\.sh|anchorbrowser\.io)[^\s)'"]*/gi,
    replacement: "[REDACTED_LIVE_URL]",
  },
];

/**
 * Redacts secrets, keys, and tokens from a plain text string.
 */
export function redactSecrets(text: string): string {
  if (!text) return "";

  let sanitized = text;
  for (const { regex, replacement } of REDACTION_PATTERNS) {
    if (typeof replacement === "string") {
      sanitized = sanitized.replace(regex, replacement);
    } else {
      sanitized = sanitized.replace(regex, replacement);
    }
  }

  return sanitized;
}

/**
 * Sanitizes an array of LLM messages before dispatch.
 */
export function redactMessages(messages: LlmMessage[]): LlmMessage[] {
  return messages.map((m) => ({
    ...m,
    content: m.content ? redactSecrets(m.content) : m.content,
  }));
}
