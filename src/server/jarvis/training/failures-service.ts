/**
 * @file failures-service.ts
 * @description TurnFailure capture, filtering, triage, and redacted review-bundle export
 *              service for JARVIS v10. Captures failures & negative feedback across Web,
 *              Telegram, and Voice transcripts (with ASR/STT metadata) and powers the
 *              Failures Inbox under `/admin/brain`.
 *
 * @responsibilities
 * - Persist redacted `TurnFailure` rows cleanly without crashing live request turns if DB is busy.
 * - List & filter `TurnFailure` entries by status, channel, or errorKind.
 * - Update failure status (`open` | `triaged` | `promoted` | `dismissed`).
 * - Generate deeply redacted Markdown + JSONL review bundles excluding API keys, cookies,
 *   OTP codes, Bearer tokens, and live browser URLs.
 *
 * @dependencies
 * - @/server/db/prisma: getPrisma
 * - @/server/jarvis/redaction: redactSecrets
 *
 * @usedBy
 * - src/server/jarvis/chat-service.ts
 * - src/server/jarvis/telegram-webhook.ts
 * - src/app/api/jarvis/voice-turn/route.ts
 * - src/app/api/admin/feedback/route.ts
 * - src/app/api/admin/failures/**
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import type { Prisma } from "@prisma/client";
import { getPrisma, isPrismaMissingSchemaError } from "@/server/db/prisma";
import { redactSecrets } from "../redaction";

export const TURN_FAILURE_STATUSES = [
  "open",
  "triaged",
  "promoted",
  "dismissed",
] as const;
export type TurnFailureStatus = (typeof TURN_FAILURE_STATUSES)[number];

export interface RecordTurnFailureInput {
  channel: "web" | "telegram" | "voice";
  userInput: string;
  assistantReply?: string | null;
  routeClass?: string | null;
  agentName?: string | null;
  provider?: string | null;
  model?: string | null;
  errorKind: string;
  errorMessage?: string | null;
  rating?: number | null;
  correction?: string | null;
  stateSnapshotJson?: Record<string, unknown> | null;
  toolReceiptsJson?: unknown[] | Record<string, unknown> | null;
  voiceTranscriptMeta?: Record<string, unknown> | null;
  status?: TurnFailureStatus;
}

export interface TurnFailureRecord {
  id: string;
  channel: string;
  userInput: string;
  assistantReply: string | null;
  routeClass: string | null;
  agentName: string | null;
  provider: string | null;
  model: string | null;
  errorKind: string;
  errorMessage: string | null;
  rating: number | null;
  correction: string | null;
  stateSnapshotJson: unknown;
  toolReceiptsJson: unknown;
  voiceTranscriptMeta: unknown;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

const EXTRA_LIVE_URL_RE =
  /https?:\/\/[^\s)'"]*(?:browserless\.io|onkernel\.com|kernel\.sh|anchorbrowser\.io)[^\s)'"]*/gi;

const COOKIE_VALUE_RE =
  /(Cookie|Set-Cookie|cookie_header|session_vault)[\s:=]+([^\n;]{8,})/gi;

export function sanitizeFailureText(text: string | null | undefined): string {
  if (!text) return "";
  return redactSecrets(text)
    .replace(EXTRA_LIVE_URL_RE, "[REDACTED_LIVE_URL]")
    .replace(COOKIE_VALUE_RE, "$1: [REDACTED_COOKIE]");
}

function sanitizeJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || value === undefined) return value;
  if (typeof value === "string") return sanitizeFailureText(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 40).map((item) => sanitizeJsonValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (
        /token|secret|password|cookie|authorization|liveurl|cdp|apikey/i.test(k)
      ) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeJsonValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

/**
 * Safely persists a redacted `TurnFailure` row without ever throwing into caller paths.
 */
export async function recordTurnFailure(
  input: RecordTurnFailureInput,
): Promise<{ recorded: boolean; id?: string }> {
  if (!process.env.DATABASE_URL && !process.env.DATABASE_URL_UNPOOLED) {
    return { recorded: false };
  }

  try {
    const prisma = getPrisma();
    const row = await prisma.turnFailure.create({
      data: {
        channel: input.channel,
        userInput: sanitizeFailureText(input.userInput).slice(0, 2000),
        assistantReply: input.assistantReply
          ? sanitizeFailureText(input.assistantReply).slice(0, 3000)
          : null,
        routeClass: input.routeClass ?? null,
        agentName: input.agentName ?? null,
        provider: input.provider ?? null,
        model: input.model ?? null,
        errorKind: input.errorKind.slice(0, 80),
        errorMessage: input.errorMessage
          ? sanitizeFailureText(input.errorMessage).slice(0, 1000)
          : null,
        rating: input.rating ?? null,
        correction: input.correction
          ? sanitizeFailureText(input.correction).slice(0, 1000)
          : null,
        stateSnapshotJson:
          input.stateSnapshotJson !== undefined &&
          input.stateSnapshotJson !== null
            ? (sanitizeJsonValue(
                input.stateSnapshotJson,
              ) as Prisma.InputJsonValue)
            : undefined,
        toolReceiptsJson:
          input.toolReceiptsJson !== undefined &&
          input.toolReceiptsJson !== null
            ? (sanitizeJsonValue(
                input.toolReceiptsJson,
              ) as Prisma.InputJsonValue)
            : undefined,
        voiceTranscriptMeta:
          input.voiceTranscriptMeta !== undefined &&
          input.voiceTranscriptMeta !== null
            ? (sanitizeJsonValue(
                input.voiceTranscriptMeta,
              ) as Prisma.InputJsonValue)
            : undefined,
        status: input.status ?? "open",
      },
      select: { id: true },
    });
    return { recorded: true, id: row.id };
  } catch (err) {
    if (!isPrismaMissingSchemaError(err)) {
      console.warn("[JARVIS TurnFailure] Capture failed (non-fatal):", err);
    }
    return { recorded: false };
  }
}

export async function listTurnFailures(options?: {
  status?: string;
  channel?: string;
  errorKind?: string;
  limit?: number;
}): Promise<TurnFailureRecord[]> {
  const prisma = getPrisma();
  const limit = Math.max(1, Math.min(200, options?.limit ?? 80));

  try {
    const rows = await prisma.turnFailure.findMany({
      where: {
        ...(options?.status && options.status !== "all"
          ? { status: options.status }
          : {}),
        ...(options?.channel && options.channel !== "all"
          ? { channel: options.channel }
          : {}),
        ...(options?.errorKind && options.errorKind !== "all"
          ? { errorKind: options.errorKind }
          : {}),
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    return rows as TurnFailureRecord[];
  } catch (err) {
    if (isPrismaMissingSchemaError(err)) {
      return [];
    }
    throw err;
  }
}

export async function updateTurnFailureStatus(
  id: string,
  status: TurnFailureStatus,
  correction?: string | null,
): Promise<TurnFailureRecord> {
  const prisma = getPrisma();
  const updated = await prisma.turnFailure.update({
    where: { id },
    data: {
      status,
      ...(correction !== undefined
        ? {
            correction: correction ? sanitizeFailureText(correction) : null,
          }
        : {}),
    },
  });
  return updated as TurnFailureRecord;
}

/**
 * Generates a purely redacted Markdown + JSONL review bundle from failures without
 * leaking keys, bearer tokens, cookies, OTPs, or live browser URLs.
 */
export function buildRedactedFailuresReviewBundle(
  failures: TurnFailureRecord[],
  generatedAt: Date = new Date(),
): {
  markdown: string;
  jsonl: string;
  count: number;
} {
  const lines: string[] = [
    `# JARVIS TurnFailure Review Bundle`,
    `Generated: ${generatedAt.toISOString()}`,
    `Total entries: ${failures.length}`,
    "",
  ];

  const jsonlLines: string[] = [];

  for (const item of failures) {
    const cleanInput = sanitizeFailureText(item.userInput);
    const cleanReply = sanitizeFailureText(item.assistantReply);
    const cleanError = sanitizeFailureText(item.errorMessage);
    const cleanCorrection = sanitizeFailureText(item.correction);

    lines.push(
      `## [${item.status.toUpperCase()}] ${item.channel.toUpperCase()} · ${item.errorKind}`,
      `- Provider/Model: ${item.provider ?? "—"} / ${item.model ?? "—"} (${item.agentName ?? "—"})`,
      `- Route: ${item.routeClass ?? "—"}`,
      `- User Input: ${cleanInput}`,
      ...(cleanReply ? [`- Assistant Reply: ${cleanReply}`] : []),
      ...(cleanError ? [`- Error: ${cleanError}`] : []),
      ...(cleanCorrection ? [`- Correction Note: ${cleanCorrection}`] : []),
      ...(item.voiceTranscriptMeta
        ? [
            `- Voice Transcript Meta: ${JSON.stringify(sanitizeJsonValue(item.voiceTranscriptMeta))}`,
          ]
        : []),
      "",
    );

    jsonlLines.push(
      JSON.stringify({
        channel: item.channel,
        errorKind: item.errorKind,
        routeClass: item.routeClass,
        agentName: item.agentName,
        provider: item.provider,
        model: item.model,
        userInput: cleanInput,
        assistantReply: cleanReply || null,
        correction: cleanCorrection || null,
        voiceTranscriptMeta: sanitizeJsonValue(
          item.voiceTranscriptMeta ?? null,
        ),
        status: item.status,
      }),
    );
  }

  return {
    markdown: lines.join("\n"),
    jsonl: jsonlLines.join("\n"),
    count: failures.length,
  };
}
