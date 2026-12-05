/**
 * @file session-service.ts
 * @description Browser session records, worker poll, and live-view commands.
 *              Live URLs stay in Redis. Postgres stores status, proof keys, and the audit log.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { getPrisma } from "@/server/db/prisma";
import { getUpstashRedisClient } from "../circuit-breaker";
import { createProposal } from "../proposal-repository";
import { resolveTelegramSecret } from "../provider-secret-service";
import { sendTelegramMessage } from "../telegram-service";
import { buildProposalReplyMarkup } from "../telegram-webhook";
import { buildBrowserShotKey, uploadB2Object } from "../storage/b2-client";
import { getJarvisSettings } from "../voice-settings-repository";
import {
  BROWSER_SITES,
  isTerminalBrowserStatus,
  type BrowserSiteId,
} from "./constants";
import {
  browserLiveUrlKey,
  clearLiveUrl,
  enqueueBrowserCommand,
  omitBrowserSecrets,
  readLiveUrl,
  storeLiveUrl,
  takeBrowserCommands,
  buildBrowserWatchNotice,
  type BrowserRedis,
} from "./live-url";
import {
  canTransitionBrowserStatus,
  isBrowserSessionExpired,
} from "./session-machine";
import {
  normalizeBrowserSiteConfig,
  shouldAutoPauseSite,
  validateSiteConfigSave,
  type BrowserSiteConfigRecord,
} from "./site-policy";

export interface BrowserSessionRecord {
  id: string;
  provider: string;
  site: string;
  sourceUrl: string | null;
  mode: string | null;
  jobApplicationId: string | null;
  status: string;
  stage: string | null;
  profileName: string | null;
  planProposalId: string | null;
  submitProposalId: string | null;
  lastScreenshotKey: string | null;
  proofKey: string | null;
  errorKind: string | null;
  unitsEstimate: number | null;
  stepLogJson: unknown;
  fieldSummaryJson: unknown;
  startedAt: Date;
  endedAt: Date | null;
  updatedAt: Date;
}

interface SessionPrisma {
  browserSession: {
    findUnique(args: unknown): Promise<BrowserSessionRecord | null>;
    findMany(args: unknown): Promise<BrowserSessionRecord[]>;
    create(args: unknown): Promise<BrowserSessionRecord>;
    update(args: unknown): Promise<BrowserSessionRecord>;
    updateMany(args: unknown): Promise<{ count: number }>;
    deleteMany(args?: unknown): Promise<{ count: number }>;
  };
  browserSiteConfig?: {
    findMany(args?: unknown): Promise<BrowserSiteConfigRecord[]>;
    upsert(args: unknown): Promise<BrowserSiteConfigRecord>;
  };
  jarvisProposal?: {
    create(args: unknown): Promise<{ id: string }>;
    findFirst(args: unknown): Promise<unknown>;
  };
}

function db(): SessionPrisma {
  return getPrisma() as unknown as SessionPrisma;
}

async function redisOrNull(): Promise<BrowserRedis | null> {
  try {
    return (await getUpstashRedisClient()) as BrowserRedis | null;
  } catch {
    return null;
  }
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function appendStep(existing: unknown, step: string): unknown[] {
  const list = Array.isArray(existing) ? [...existing] : [];
  list.push({ at: new Date().toISOString(), step });
  return list.slice(-40);
}

export async function listBrowserSiteConfigs(
  client?: SessionPrisma,
): Promise<BrowserSiteConfigRecord[]> {
  const prisma = client ?? db();
  const rows = prisma.browserSiteConfig?.findMany
    ? await prisma.browserSiteConfig.findMany()
    : [];
  return BROWSER_SITES.map((site) =>
    normalizeBrowserSiteConfig(
      site,
      rows.find((row) => row.site === site) ?? null,
    ),
  );
}

export async function saveBrowserSiteConfig(
  input: {
    site: string;
    mode: string;
    dailyCap: number;
    provider: string;
    profileName?: string | null;
    riskAcknowledged?: boolean;
  },
  client?: SessionPrisma,
): Promise<BrowserSiteConfigRecord> {
  const prisma = client ?? db();
  const existing = (await listBrowserSiteConfigs(prisma)).find(
    (row) => row.site === input.site,
  );
  const saved = validateSiteConfigSave({
    ...input,
    existingRiskAckAt: existing?.riskAckAt ?? null,
  });
  if (!saved.ok) throw new Error(saved.error);
  if (!prisma.browserSiteConfig?.upsert) {
    throw new Error("Browser site storage is unavailable.");
  }
  await prisma.browserSiteConfig.upsert({
    where: { site: saved.record.site },
    update: { ...saved.record, updatedAt: new Date() },
    create: saved.record,
  });
  return saved.record;
}

export async function clearBrowserSitePause(
  site: BrowserSiteId,
  client?: SessionPrisma,
): Promise<void> {
  const prisma = client ?? db();
  const current = (await listBrowserSiteConfigs(prisma)).find(
    (row) => row.site === site,
  );
  if (!current || !prisma.browserSiteConfig?.upsert) return;
  await prisma.browserSiteConfig.upsert({
    where: { site },
    update: {
      ...current,
      autoPausedAt: null,
      autoPauseReason: null,
      updatedAt: new Date(),
    },
    create: current,
  });
}

export async function createQueuedBrowserSession(
  payload: Record<string, unknown>,
  proposalId: string,
  client?: SessionPrisma,
): Promise<BrowserSessionRecord> {
  const prisma = client ?? db();
  const settings = await getJarvisSettings().catch(() => null);
  if (settings?.browserKillSwitch) {
    throw new Error("The browser kill switch is on.");
  }
  const site = String(payload.site || "");
  if (site === "linkedin" && payload.mode === "auto_with_review") {
    throw new Error("LinkedIn cannot auto-apply.");
  }
  const requestedProvider =
    typeof payload.provider === "string" && payload.provider !== "smart"
      ? payload.provider
      : null;

  let resolvedProvider = requestedProvider || "browserless";
  let executionMode = resolvedProvider === "kernel" ? "remote_exec" : "cdp";

  if (!client && !requestedProvider) {
    try {
      const { routeBrowserProvider } = await import("./provider-router");
      const routed = await routeBrowserProvider({ site });
      if (routed) {
        resolvedProvider = routed.provider;
        executionMode = routed.executionMode;
      }
    } catch {
      // Fallback to existing default when router or secrets unavailable
    }
  }

  const created = await prisma.browserSession.create({
    data: {
      provider: resolvedProvider,
      executionMode,
      site,
      sourceUrl: String(payload.sourceUrl || ""),
      mode: String(payload.mode || "assist"),
      jobApplicationId:
        typeof payload.jobApplicationId === "string"
          ? payload.jobApplicationId
          : null,
      status: "queued",
      stage: "plan_approved",
      profileName:
        typeof payload.profileName === "string" ? payload.profileName : null,
      planProposalId: proposalId,
      unitsEstimate:
        typeof payload.unitsEstimate === "number"
          ? payload.unitsEstimate
          : null,
      fieldSummaryJson: {
        answers: payload.answers ?? {},
        unknownQuestions: payload.unknownQuestions ?? [],
        allowedHosts: payload.allowedHosts ?? [],
        company: payload.company ?? "",
        role: payload.role ?? "",
      },
      stepLogJson: [{ at: new Date().toISOString(), step: "plan_approved" }],
    },
  });

  if (
    !client &&
    executionMode === "remote_exec" &&
    resolvedProvider === "kernel"
  ) {
    await import("@/inngest/client")
      .then(({ inngest }) =>
        inngest.send({
          name: "jarvis/browser.apply",
          data: { sessionId: created.id },
        }),
      )
      .catch(() => {});
  }

  return created;
}

export async function markBrowserSubmitApproved(
  payload: Record<string, unknown>,
  client?: SessionPrisma,
): Promise<{ sessionId: string }> {
  const prisma = client ?? db();
  const sessionId = String(payload.sessionId || "");
  const session = await prisma.browserSession.findUnique({
    where: { id: sessionId },
  });
  if (!session) throw new Error("Browser session not found.");
  if (session.site === "linkedin") {
    throw new Error("LinkedIn assist never clicks Apply or Submit.");
  }
  if (session.status !== "review") {
    throw new Error("Submit is only available while the session is in review.");
  }
  await prisma.browserSession.update({
    where: { id: sessionId },
    data: {
      status: "submitting",
      stage: "submit_approved",
      stepLogJson: appendStep(session.stepLogJson, "submit_approved"),
      updatedAt: new Date(),
    },
  });
  const redis = await redisOrNull();
  if (redis) await enqueueBrowserCommand(redis, sessionId, "submit_approved");
  if (
    !client &&
    (session as { executionMode?: string }).executionMode === "remote_exec"
  ) {
    await import("@/inngest/client")
      .then(({ inngest }) =>
        inngest.send({
          name: "jarvis/browser.submit_approved",
          data: { sessionId },
        }),
      )
      .catch(() => {});
  }
  return { sessionId };
}

export interface WorkerAssignment {
  id: string;
  provider: string;
  site: string;
  mode: string;
  status: string;
  sourceUrl: string;
  profileName: string | null;
  allowedHosts: string[];
  answers: Record<string, unknown>;
  unknownQuestions: string[];
  timeoutMs: number;
  resumePath: string;
  commands: string[];
}

function toAssignment(
  session: BrowserSessionRecord,
  timeoutMs: number,
  commands: string[],
): WorkerAssignment | null {
  const summary = asObject(session.fieldSummaryJson);
  const sourceUrl = session.sourceUrl || "";
  if (!sourceUrl) return null;
  const hosts = Array.isArray(summary.allowedHosts)
    ? summary.allowedHosts.filter(
        (item): item is string => typeof item === "string",
      )
    : [];
  return {
    id: session.id,
    provider: session.provider,
    site: session.site,
    mode: session.mode || "assist",
    status: session.status,
    sourceUrl,
    profileName: session.profileName,
    allowedHosts: hosts,
    answers: asObject(summary.answers),
    unknownQuestions: Array.isArray(summary.unknownQuestions)
      ? summary.unknownQuestions.filter(
          (item): item is string => typeof item === "string",
        )
      : [],
    timeoutMs,
    resumePath: "/api/resume",
    commands,
  };
}

export async function pollBrowserWorker(
  client?: SessionPrisma,
): Promise<{ stopAll: boolean; sessions: WorkerAssignment[] }> {
  const prisma = client ?? db();
  const settings = await getJarvisSettings();
  const sessionMinutes = settings.browserSessionMinutes ?? 10;
  await expireOverdueSessions(sessionMinutes, prisma);
  const redis = await redisOrNull();
  if (settings.browserKillSwitch === true) {
    const active = await prisma.browserSession.findMany({
      where: {
        status: { notIn: ["submitted", "failed", "cancelled", "expired"] },
      },
    });
    for (const session of active) {
      await prisma.browserSession.update({
        where: { id: session.id },
        data: {
          status: "cancelled",
          stage: "kill_switch",
          endedAt: new Date(),
          stepLogJson: appendStep(session.stepLogJson, "kill_switch"),
          updatedAt: new Date(),
        },
      });
      if (redis) {
        await enqueueBrowserCommand(redis, session.id, "stop");
        await clearLiveUrl(redis, session.id);
      }
    }
    return { stopAll: true, sessions: [] };
  }
  const open = await prisma.browserSession.findMany({
    where: {
      status: {
        in: [
          "queued",
          "connecting",
          "logging_in",
          "needs_human",
          "filling",
          "review",
          "submitting",
        ],
      },
    },
    orderBy: { startedAt: "asc" },
  });
  const timeoutMs = sessionMinutes * 60_000;
  const sessions: WorkerAssignment[] = [];
  for (const session of open) {
    if (
      (session as { executionMode?: string }).executionMode === "remote_exec"
    ) {
      continue;
    }
    if (session.status === "queued") {
      await prisma.browserSession.update({
        where: { id: session.id },
        data: { status: "connecting", updatedAt: new Date() },
      });
      session.status = "connecting";
    }
    const commands = redis ? await takeBrowserCommands(redis, session.id) : [];
    const assignment = toAssignment(session, timeoutMs, commands);
    if (assignment) sessions.push(assignment);
  }
  return { stopAll: false, sessions };
}

export async function expireOverdueSessions(
  sessionMinutes: number,
  client?: SessionPrisma,
): Promise<number> {
  const prisma = client ?? db();
  const open = await prisma.browserSession.findMany({
    where: {
      status: { notIn: ["submitted", "failed", "cancelled", "expired"] },
    },
  });
  let expired = 0;
  for (const session of open) {
    if (!isBrowserSessionExpired(session.startedAt, sessionMinutes)) continue;
    await prisma.browserSession.update({
      where: { id: session.id },
      data: {
        status: "expired",
        errorKind: "timeout",
        endedAt: new Date(),
        stepLogJson: appendStep(session.stepLogJson, "expired"),
        updatedAt: new Date(),
      },
    });
    expired += 1;
  }
  return expired;
}

export interface WorkerEventInput {
  sessionId: string;
  status?: string;
  stage?: string;
  errorKind?: string;
  step?: string;
  fieldSummary?: Record<string, unknown>;
  screenshotBase64?: string;
  liveURL?: string;
  liveUrlTtlSeconds?: number;
  unitsEstimate?: number;
}

export async function applyWorkerEvent(
  input: WorkerEventInput,
  client?: SessionPrisma,
): Promise<{ ok: true; storedLiveUrl: boolean }> {
  const prisma = client ?? db();
  const session = await prisma.browserSession.findUnique({
    where: { id: input.sessionId },
  });
  if (!session) throw new Error("Browser session not found.");
  const nextStatus = input.status || session.status;
  if (!canTransitionBrowserStatus(session.status, nextStatus)) {
    throw new Error(`Cannot move ${session.status} to ${nextStatus}.`);
  }
  let liveStored = false;
  const redis = await redisOrNull();
  if (input.liveURL && redis) {
    const settings = await getJarvisSettings();
    const ttl =
      input.liveUrlTtlSeconds ?? (settings.browserSessionMinutes ?? 10) * 60;
    await storeLiveUrl(redis, session.id, input.liveURL, ttl);
    liveStored = true;
  }
  if (isTerminalBrowserStatus(nextStatus)) {
    await clearLiveUrl(redis, session.id);
  }

  let shotKey = session.lastScreenshotKey;
  let proofKey = session.proofKey;
  if (input.screenshotBase64) {
    try {
      const key = buildBrowserShotKey(
        session.id,
        nextStatus === "submitted" ? "confirmation" : nextStatus,
      );
      await uploadB2Object({
        key,
        body: Buffer.from(input.screenshotBase64, "base64"),
        contentType: "image/jpeg",
      });
      shotKey = key;
      if (nextStatus === "submitted") proofKey = key;
    } catch {
      shotKey = session.lastScreenshotKey;
    }
  }

  const safeSummary = input.fieldSummary
    ? (omitBrowserSecrets(input.fieldSummary) as Record<string, unknown>)
    : null;
  const mergedSummary = {
    ...asObject(session.fieldSummaryJson),
    ...(safeSummary ?? {}),
  };
  const step = input.step
    ? appendStep(session.stepLogJson, input.step)
    : session.stepLogJson;
  const updated = await prisma.browserSession.update({
    where: { id: session.id },
    data: {
      status: nextStatus,
      stage: input.stage ?? session.stage,
      errorKind: input.errorKind ?? session.errorKind,
      unitsEstimate: input.unitsEstimate ?? session.unitsEstimate,
      lastScreenshotKey: shotKey,
      proofKey,
      fieldSummaryJson: omitBrowserSecrets(mergedSummary),
      stepLogJson: step,
      endedAt: isTerminalBrowserStatus(nextStatus)
        ? new Date()
        : session.endedAt,
      updatedAt: new Date(),
    },
  });

  let submitProposalId = session.submitProposalId;
  if (
    nextStatus === "review" &&
    !submitProposalId &&
    session.site !== "linkedin"
  ) {
    const { proposal } = await createProposal({
      source: "chat",
      kind: "browser_apply_submit",
      summary: `Submit the ${session.site} application after checking the review screenshot.`,
      payload: {
        sessionId: session.id,
        site: session.site,
        sourceUrl: session.sourceUrl,
        fieldSummary: omitBrowserSecrets(mergedSummary),
      },
    });
    submitProposalId = proposal.id;
    await prisma.browserSession.update({
      where: { id: session.id },
      data: { submitProposalId },
    });
  }

  if (input.errorKind === "blocked") {
    const prior = await prisma.browserSession.findMany({
      where: { site: session.site, id: { not: session.id } },
      orderBy: { startedAt: "desc" },
      take: 1,
    });
    const kinds = [input.errorKind, prior[0]?.errorKind || ""].filter(Boolean);
    if (shouldAutoPauseSite(kinds) && prisma.browserSiteConfig?.upsert) {
      const current = (await listBrowserSiteConfigs(prisma)).find(
        (row) => row.site === session.site,
      );
      if (current) {
        await prisma.browserSiteConfig.upsert({
          where: { site: session.site },
          update: {
            ...current,
            autoPausedAt: new Date(),
            autoPauseReason: "Paused after two blocked outcomes.",
            updatedAt: new Date(),
          },
          create: {
            ...current,
            autoPausedAt: new Date(),
            autoPauseReason: "Paused after two blocked outcomes.",
          },
        });
      }
    }
  }

  if (input.step || input.status) {
    const notice = buildBrowserWatchNotice({
      site: updated.site,
      status: updated.status,
      summary: input.step || "Session updated.",
    });
    await notifyBrowserWatch(notice, submitProposalId);
  }
  return { ok: true, storedLiveUrl: liveStored };
}

async function notifyBrowserWatch(
  text: string,
  proposalId: string | null,
): Promise<void> {
  try {
    const chatId = await resolveTelegramSecret("telegram_chat");
    if (!chatId) return;
    await sendTelegramMessage(chatId, text, undefined, {
      ...(proposalId
        ? { replyMarkup: buildProposalReplyMarkup(proposalId) }
        : {}),
    });
  } catch {
    // Telegram is optional. The admin panel still has the session.
  }
}

export async function listBrowserSessions(
  activeOnly: boolean,
  client?: SessionPrisma,
): Promise<Array<BrowserSessionRecord & { liveUrl: string | null }>> {
  const prisma = client ?? db();
  const rows = await prisma.browserSession.findMany({
    where: activeOnly
      ? { status: { notIn: ["submitted", "failed", "cancelled", "expired"] } }
      : {},
    orderBy: { startedAt: "desc" },
    take: 20,
  });
  const redis = await redisOrNull();
  const visible = [];
  for (const row of rows) {
    const liveUrl = redis ? await readLiveUrl(redis, row.id) : null;
    visible.push({
      ...row,
      fieldSummaryJson: omitBrowserSecrets(row.fieldSummaryJson),
      stepLogJson: omitBrowserSecrets(row.stepLogJson),
      liveUrl,
    });
  }
  return visible;
}

export async function enqueueSessionCommand(
  sessionId: string,
  command:
    "stop" | "pause" | "resume" | "takeover" | "human_done" | "assist_done",
  client?: SessionPrisma,
): Promise<void> {
  const prisma = client ?? db();
  const session = await prisma.browserSession.findUnique({
    where: { id: sessionId },
  });
  if (!session) throw new Error("Browser session not found.");
  if (command === "stop") {
    await prisma.browserSession.update({
      where: { id: sessionId },
      data: {
        status: "cancelled",
        stage: "stopped",
        endedAt: new Date(),
        stepLogJson: appendStep(session.stepLogJson, "stopped"),
        updatedAt: new Date(),
      },
    });
  }
  if (command === "assist_done") {
    if (session.site !== "linkedin") {
      throw new Error("Only LinkedIn assist uses the I-applied confirmation.");
    }
    await prisma.browserSession.update({
      where: { id: sessionId },
      data: {
        status: "submitted",
        stage: "user_confirmed",
        endedAt: new Date(),
        stepLogJson: appendStep(session.stepLogJson, "user_confirmed_apply"),
        updatedAt: new Date(),
      },
    });
  }
  const redis = await redisOrNull();
  if (redis) {
    await enqueueBrowserCommand(redis, sessionId, command);
    if (command === "stop" || command === "assist_done") {
      await clearLiveUrl(redis, sessionId);
    }
  }
}

export async function readWorkerBrowserConfig(sessionId: string): Promise<{
  provider: string;
  token: string | null;
  region: string;
  proxy: string | null;
  timeoutMs: number;
}> {
  const session = await db().browserSession.findUnique({
    where: { id: sessionId },
  });
  if (!session || isTerminalBrowserStatus(session.status)) {
    throw new Error("Session is not active.");
  }
  const settings = await getJarvisSettings();
  const { resolveBrowserlessToken, resolveBrowserlessProxy } =
    await import("./browserless-secret-service");
  const { resolveAnchorApiKey } = await import("./anchor-secret-service");
  const token =
    session.provider === "browserless"
      ? await resolveBrowserlessToken()
      : session.provider === "anchor"
        ? await resolveAnchorApiKey()
        : null;
  const proxy =
    session.provider === "browserless" ? await resolveBrowserlessProxy() : null;
  return {
    provider: session.provider,
    token,
    region: settings.browserlessRegion ?? "lon",
    proxy,
    timeoutMs: (settings.browserSessionMinutes ?? 10) * 60_000,
  };
}

export { browserLiveUrlKey };
