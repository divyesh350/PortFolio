/**
 * @file voice-timing.ts
 * @description Pure Server-Timing serialization, parsing, and end-to-end waterfall
 *              breakdown helpers for JARVIS Live Call latency diagnostics.
 *
 * @responsibilities
 * - Format W3C `Server-Timing` HTTP response header entries safely.
 * - Parse `Server-Timing` header entries in browser or test runtimes.
 * - Compute per-stage latency percentages and identify the single dominant bar
 *   across `vad_ms`, `stt_ms`, `llm_ttft_ms`, `llm_total_ms`, `tts_ttfb_ms`, and `client_play_ms`.
 *
 * @dependencies
 * - None (pure TypeScript shared between API routes, hooks, and unit tests)
 *
 * @usedBy
 * - src/app/api/jarvis/voice-turn/route.ts
 * - src/hooks/use-live-voice-call.ts
 * - tests/jarvis-voice-timing.test.ts
 *
 * @author Divyesh
 * @created 2026-11-26
 */

export interface LiveCallTimingMetrics {
  vad_ms: number | null;
  stt_ms: number | null;
  llm_ttft_ms: number | null;
  llm_total_ms: number | null;
  tts_ttfb_ms: number | null;
  client_play_ms: number | null;
}

export interface LiveCallServerTimingEntry {
  name: string;
  dur: number;
  desc?: string;
}

export interface ParsedServerTimingMetric {
  dur: number;
  desc?: string;
}

export interface LiveCallTurnTimingSummary {
  metrics: LiveCallTimingMetrics;
  totalE2eMs: number;
  httpTtfbMs: number | null;
  netOverheadMs: number | null;
  dominantBar: {
    name: string;
    ms: number;
    pct: number;
  } | null;
  percentages: Record<string, number>;
  voiceProvider: string | null;
  llmModel: string | null;
  serverTimingHeader: string | null;
  message: string;
  breakdown: Record<string, unknown>;
}

const VALID_METRIC_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Clamps a numeric latency value to a non-negative rounded integer millisecond count.
 */
export function sanitizeTimingMs(
  value: number | null | undefined,
): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return null;
  }
  return Math.max(0, Math.round(value));
}

/**
 * Parses an optional client-submitted millisecond timing field (e.g. FormData `vadMs`).
 */
export function parseOptionalTimingMs(raw: unknown): number | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  // Cap at 10 minutes to ignore corrupted client timestamps
  return Math.min(600_000, Math.round(parsed));
}

function sanitizeHeaderDesc(raw: string): string {
  return raw
    .replace(/["\\;\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

/**
 * Serializes metrics into a standards-compliant W3C `Server-Timing` HTTP header value.
 */
export function formatServerTimingHeader(
  entries: LiveCallServerTimingEntry[],
): string {
  const parts: string[] = [];

  for (const entry of entries) {
    const name = entry.name.trim();
    if (!VALID_METRIC_NAME_RE.test(name)) continue;
    const dur = sanitizeTimingMs(entry.dur);
    if (dur === null) continue;

    const cleanDesc = entry.desc ? sanitizeHeaderDesc(entry.desc) : "";
    if (cleanDesc) {
      parts.push(`${name};dur=${dur};desc="${cleanDesc}"`);
    } else {
      parts.push(`${name};dur=${dur}`);
    }
  }

  return parts.join(", ");
}

function splitOutsideQuotes(input: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch === '"' && input[i - 1] !== "\\") {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (ch === delimiter && !inQuotes) {
      result.push(current);
      current = "";
      continue;
    }
    current += ch;
  }

  if (current) {
    result.push(current);
  }
  return result;
}

/**
 * Parses a `Server-Timing` HTTP header into a map keyed by metric name.
 */
export function parseServerTimingHeader(
  headerValue: string | null | undefined,
): Record<string, ParsedServerTimingMetric> {
  const parsed: Record<string, ParsedServerTimingMetric> = {};
  if (!headerValue || !headerValue.trim()) {
    return parsed;
  }

  const metricChunks = splitOutsideQuotes(headerValue, ",");
  for (const rawChunk of metricChunks) {
    const segments = splitOutsideQuotes(rawChunk, ";")
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length === 0) continue;

    const name = segments[0]!;
    if (!VALID_METRIC_NAME_RE.test(name)) continue;

    let dur: number | null = null;
    let desc: string | undefined;

    for (let i = 1; i < segments.length; i++) {
      const param = segments[i]!;
      const eqIdx = param.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = param.slice(0, eqIdx).trim().toLowerCase();
      let val = param.slice(eqIdx + 1).trim();

      if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
        val = val.slice(1, -1);
      }

      if (key === "dur") {
        const num = Number(val);
        if (Number.isFinite(num) && num >= 0) {
          dur = Math.round(num);
        }
      } else if (key === "desc" && val) {
        desc = val;
      }
    }

    if (dur !== null) {
      parsed[name] = desc ? { dur, desc } : { dur };
    }
  }

  return parsed;
}

function formatMs(val: number | null): string {
  return val === null ? "n/a" : `${val}ms`;
}

/**
 * Builds a complete waterfall summary and single-line console log message for one Live Call turn.
 */
export function summarizeLiveCallTurnTimings(
  rawMetrics: LiveCallTimingMetrics,
  options?: {
    httpTtfbMs?: number | null;
    totalE2eMs?: number | null;
    voiceProvider?: string | null;
    llmModel?: string | null;
    serverTimingHeader?: string | null;
  },
): LiveCallTurnTimingSummary {
  const metrics: LiveCallTimingMetrics = {
    vad_ms: sanitizeTimingMs(rawMetrics.vad_ms),
    stt_ms: sanitizeTimingMs(rawMetrics.stt_ms),
    llm_ttft_ms: sanitizeTimingMs(rawMetrics.llm_ttft_ms),
    llm_total_ms: sanitizeTimingMs(rawMetrics.llm_total_ms),
    tts_ttfb_ms: sanitizeTimingMs(rawMetrics.tts_ttfb_ms),
    client_play_ms: sanitizeTimingMs(rawMetrics.client_play_ms),
  };

  const sequentialSum =
    (metrics.vad_ms ?? 0) +
    (metrics.stt_ms ?? 0) +
    (metrics.llm_total_ms ?? 0) +
    (metrics.tts_ttfb_ms ?? 0) +
    (metrics.client_play_ms ?? 0);

  const rawTotalE2e = sanitizeTimingMs(options?.totalE2eMs);
  const totalE2eMs =
    rawTotalE2e !== null && rawTotalE2e >= sequentialSum
      ? rawTotalE2e
      : sequentialSum;

  const httpTtfbMs = sanitizeTimingMs(options?.httpTtfbMs);
  const netOverheadMs =
    rawTotalE2e !== null
      ? Math.max(0, totalE2eMs - sequentialSum)
      : httpTtfbMs !== null
        ? Math.max(
            0,
            httpTtfbMs -
              ((metrics.stt_ms ?? 0) +
                (metrics.llm_total_ms ?? 0) +
                (metrics.tts_ttfb_ms ?? 0)),
          )
        : null;

  const stages: Array<{ name: string; ms: number | null }> = [
    { name: "vad_ms", ms: metrics.vad_ms },
    { name: "stt_ms", ms: metrics.stt_ms },
    { name: "llm_total_ms", ms: metrics.llm_total_ms },
    { name: "tts_ttfb_ms", ms: metrics.tts_ttfb_ms },
    { name: "client_play_ms", ms: metrics.client_play_ms },
    ...(netOverheadMs !== null && netOverheadMs > 0
      ? [{ name: "net_overhead_ms", ms: netOverheadMs }]
      : []),
  ];

  const percentages: Record<string, number> = {};
  let dominantBar: LiveCallTurnTimingSummary["dominantBar"] = null;

  if (totalE2eMs > 0) {
    for (const stage of stages) {
      if (stage.ms === null) continue;
      const pct = Math.round((stage.ms / totalE2eMs) * 100);
      percentages[stage.name] = pct;
      if (!dominantBar || stage.ms > dominantBar.ms) {
        dominantBar = { name: stage.name, ms: stage.ms, pct };
      }
    }
    if (metrics.llm_ttft_ms !== null) {
      percentages.llm_ttft_ms = Math.round(
        (metrics.llm_ttft_ms / totalE2eMs) * 100,
      );
    }
  }

  const voiceProvider = options?.voiceProvider ?? null;
  const llmModel = options?.llmModel ?? null;
  const serverTimingHeader = options?.serverTimingHeader ?? null;

  const topText = dominantBar
    ? `top=${dominantBar.name} (${dominantBar.pct}%)`
    : "top=n/a";
  const metaTags = [
    netOverheadMs !== null ? `overhead_ms=${netOverheadMs}ms` : null,
    voiceProvider ? `tts=${voiceProvider}` : null,
    llmModel ? `model=${llmModel}` : null,
  ]
    .filter(Boolean)
    .join(", ");

  const message =
    `[JARVIS LiveCall Timing] total_e2e_ms=${totalE2eMs}ms | ${topText} | ` +
    `vad_ms=${formatMs(metrics.vad_ms)} ` +
    `stt_ms=${formatMs(metrics.stt_ms)} ` +
    `llm_ttft_ms=${formatMs(metrics.llm_ttft_ms)} ` +
    `llm_total_ms=${formatMs(metrics.llm_total_ms)} ` +
    `tts_ttfb_ms=${formatMs(metrics.tts_ttfb_ms)} ` +
    `client_play_ms=${formatMs(metrics.client_play_ms)}` +
    (metaTags ? ` (${metaTags})` : "");

  return {
    metrics,
    totalE2eMs,
    httpTtfbMs,
    netOverheadMs,
    dominantBar,
    percentages,
    voiceProvider,
    llmModel,
    serverTimingHeader,
    message,
    breakdown: {
      ...metrics,
      net_overhead_ms: netOverheadMs,
      http_ttfb_ms: httpTtfbMs,
      total_e2e_ms: totalE2eMs,
      dominant_bar: dominantBar,
      percentages,
      tts_provider: voiceProvider,
      llm_model: llmModel,
      server_timing: serverTimingHeader,
    },
  };
}
