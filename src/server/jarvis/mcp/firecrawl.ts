/**
 * @file firecrawl.ts
 * @description Short-lived Streamable HTTP MCP client for Firecrawl v2 search and scrape.
 *              Resolves encrypted FIRECRAWL_API_KEY (falls back to keyless calls if unset),
 *              caches raw MCP responses in Upstash Redis for 15 minutes, and truncates
 *              scraped markdown to 6,000 characters before re-entering the JARVIS tool loop.
 *
 * @responsibilities
 * - Connect per tool call to https://mcp.firecrawl.dev/v2/mcp via StreamableHTTPClientTransport.
 * - Map JARVIS tools (webSearch, scrapeUrl) to remote MCP tool names (firecrawl_search, firecrawl_scrape).
 * - Cache raw results in Redis under `firecrawl:cache:<sha256>` with 15m TTL (skip if Redis unset).
 * - Surface auth, rate-limit, or transport failures as structured tool errors (never throw chat failures).
 * - Truncate scraped markdown strictly to 6,000 characters.
 *
 * @dependencies
 * - node:crypto: SHA-256 cache key hashing
 * - @modelcontextprotocol/sdk/client/index.js: MCP Client
 * - @modelcontextprotocol/sdk/client/streamableHttp.js: StreamableHTTPClientTransport
 * - src/server/jarvis/circuit-breaker.ts: getUpstashRedisClient
 * - src/server/jarvis/provider-secret-service.ts: resolveIntegrationSecret
 * - src/server/jarvis/proposal-repository.ts: canonicalizeJson
 * - src/server/jarvis/usage-log.ts: recordApiUsage
 *
 * @usedBy
 * - src/server/jarvis/tool-orchestrator.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import crypto from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { getUpstashRedisClient } from "../circuit-breaker";
import { canonicalizeJson } from "../proposal-repository";
import { resolveIntegrationSecret } from "../provider-secret-service";
import { recordApiUsage } from "../usage-log";

export const FIRECRAWL_MCP_URL = "https://mcp.firecrawl.dev/v2/mcp";
export const FIRECRAWL_CACHE_TTL_SECONDS = 15 * 60;
export const MAX_SCRAPED_MARKDOWN_CHARS = 6000;

export const FIRECRAWL_REMOTE_TOOLS = {
  webSearch: "firecrawl_search",
  scrapeUrl: "firecrawl_scrape",
} as const;

export interface FirecrawlToolResult {
  ok: boolean;
  cached?: boolean;
  latencyMs?: number;
  content?: string;
  truncated?: boolean;
  error?: string;
}

/**
 * Computes a deterministic Redis cache key `firecrawl:cache:<sha256>` for a tool call.
 */
export function buildFirecrawlCacheKey(
  remoteToolName: string,
  args: Record<string, unknown>,
): string {
  const digest = crypto
    .createHash("sha256")
    .update(`${remoteToolName}:${canonicalizeJson(args)}`)
    .digest("hex");
  return `firecrawl:cache:${digest}`;
}

/**
 * Truncates scraped markdown cleanly at MAX_SCRAPED_MARKDOWN_CHARS.
 */
export function truncateFirecrawlMarkdown(
  rawText: string,
  maxChars = MAX_SCRAPED_MARKDOWN_CHARS,
): { text: string; truncated: boolean } {
  if (rawText.length <= maxChars) {
    return { text: rawText, truncated: false };
  }
  const suffix = "\n\n[Truncated at 6,000 characters]";
  const sliceLen = Math.max(0, maxChars - suffix.length);
  return {
    text: rawText.slice(0, sliceLen) + suffix,
    truncated: true,
  };
}

function extractMcpTextContent(result: {
  content?: Array<{ type?: string; text?: string }>;
}): string {
  const parts = (result.content ?? [])
    .filter((item) => item && typeof item.text === "string")
    .map((item) => item.text as string);
  if (parts.length > 0) {
    return parts.join("\n\n");
  }
  return JSON.stringify(result);
}

export interface FirecrawlCallDeps {
  apiKeyOverride?: string | null;
  resolveApiKey?: () => Promise<string | null>;
  getRedis?: typeof getUpstashRedisClient;
  callRemoteTool?: (
    remoteToolName: string,
    args: Record<string, unknown>,
    apiKey: string | null,
  ) => Promise<{ isError?: boolean; text: string }>;
}

async function defaultCallRemoteTool(
  remoteToolName: string,
  args: Record<string, unknown>,
  apiKey: string | null,
): Promise<{ isError?: boolean; text: string }> {
  const transport = new StreamableHTTPClientTransport(
    new URL(FIRECRAWL_MCP_URL),
    apiKey
      ? {
          requestInit: {
            headers: {
              Authorization: `Bearer ${apiKey}`,
            },
          },
        }
      : undefined,
  );

  const client = new Client({
    name: "jarvis-firecrawl-client",
    version: "1.0.0",
  });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: remoteToolName,
      arguments: args,
    });
    const text = extractMcpTextContent(
      result as { content?: Array<{ type?: string; text?: string }> },
    );
    return {
      isError: Boolean((result as { isError?: boolean }).isError),
      text,
    };
  } finally {
    await client.close().catch(() => {});
  }
}

async function executeCachedFirecrawlCall(
  operation: "web_search" | "scrape_url",
  remoteToolName: string,
  args: Record<string, unknown>,
  deps?: FirecrawlCallDeps,
): Promise<FirecrawlToolResult> {
  const startTime = performance.now();
  const cacheKey = buildFirecrawlCacheKey(remoteToolName, args);
  const getRedis = deps?.getRedis ?? getUpstashRedisClient;
  const redis = await getRedis().catch(() => null);

  if (redis) {
    try {
      const cached = await redis.get<string>(cacheKey);
      if (typeof cached === "string" && cached.length > 0) {
        const { text, truncated } = truncateFirecrawlMarkdown(cached);
        return {
          ok: true,
          cached: true,
          latencyMs: Math.round(performance.now() - startTime),
          content: text,
          truncated,
        };
      }
    } catch {
      // Skip cache on Redis read error
    }
  }

  const resolveKey =
    deps?.apiKeyOverride !== undefined
      ? () => Promise.resolve(deps.apiKeyOverride ?? null)
      : (deps?.resolveApiKey ?? (() => resolveIntegrationSecret("firecrawl")));
  const callRemote = deps?.callRemoteTool ?? defaultCallRemoteTool;

  try {
    const apiKey = await resolveKey();
    const remote = await callRemote(remoteToolName, args, apiKey);
    const latencyMs = Math.round(performance.now() - startTime);

    if (remote.isError) {
      recordApiUsage({
        surface: "search",
        operation,
        provider: "firecrawl",
        model: remoteToolName,
        latencyMs,
        statusCode: 429,
        errorMessage: "MCP_TOOL_ERROR",
      });
      return {
        ok: false,
        latencyMs,
        error: remote.text || "Firecrawl MCP returned an error.",
      };
    }

    if (redis && remote.text) {
      try {
        await redis.set(cacheKey, remote.text, {
          ex: FIRECRAWL_CACHE_TTL_SECONDS,
        });
      } catch {
        // Non-fatal if cache write fails
      }
    }

    recordApiUsage({
      surface: "search",
      operation,
      provider: "firecrawl",
      model: remoteToolName,
      latencyMs,
      statusCode: 200,
    });

    const { text, truncated } = truncateFirecrawlMarkdown(remote.text);
    return {
      ok: true,
      cached: false,
      latencyMs,
      content: text,
      truncated,
    };
  } catch (err: unknown) {
    const latencyMs = Math.round(performance.now() - startTime);
    const message =
      err instanceof Error ? err.message : "Firecrawl MCP call failed.";
    const statusCode = /401|unauthorized/i.test(message)
      ? 401
      : /429|rate.?limit/i.test(message)
        ? 429
        : 502;

    recordApiUsage({
      surface: "search",
      operation,
      provider: "firecrawl",
      model: remoteToolName,
      latencyMs,
      statusCode,
      errorMessage: `HTTP ${statusCode}`,
    });

    return {
      ok: false,
      latencyMs,
      error: message,
    };
  }
}

/**
 * Searches the live web via Firecrawl MCP (`firecrawl_search`) with 15-minute Redis caching.
 */
export async function searchWebViaFirecrawl(
  query: string,
  limit = 5,
  deps?: FirecrawlCallDeps,
): Promise<FirecrawlToolResult> {
  const cleanQuery = query.trim();
  const safeLimit = Math.max(1, Math.min(10, Math.round(limit)));
  return executeCachedFirecrawlCall(
    "web_search",
    FIRECRAWL_REMOTE_TOOLS.webSearch,
    { query: cleanQuery, limit: safeLimit },
    deps,
  );
}

/**
 * Scrapes a web page as markdown via Firecrawl MCP (`firecrawl_scrape`) and truncates to 6,000 chars.
 */
export async function scrapeUrlViaFirecrawl(
  url: string,
  deps?: FirecrawlCallDeps,
): Promise<FirecrawlToolResult> {
  return executeCachedFirecrawlCall(
    "scrape_url",
    FIRECRAWL_REMOTE_TOOLS.scrapeUrl,
    {
      url: url.trim(),
      formats: ["markdown"],
      onlyMainContent: true,
    },
    deps,
  );
}
