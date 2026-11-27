/**
 * @file job-scout.ts
 * @description Daily Career Page Job Scout (runs at 08:30 IST via /api/cron/jarvis or manually
 *              from /admin/schedules and /admin/jarvis/finance). Searches ONLY direct company
 *              career pages and ATS portals via Firecrawl Remote MCP, filters strictly through
 *              domain-policy.ts, scores fit against the active Resume via Gemini 4 Hydrogen,
 *              deduplicates by canonical urlHash, queues matches, and alerts Divyesh on Telegram
 *              with interactive Approve Auto-Apply / Skip inline buttons.
 *
 * @responsibilities
 * - Skip execution and log `"skipped"` in CronRunLog when `jobScoutPaused` is true.
 * - Query direct ATS portals (`greenhouse`, `lever`, `ashby`, `smartrecruiters`, `wellfound`).
 * - Enforce `validateCareerPageUrl` on every URL (never admitting LinkedIn/Naukri/Indeed/etc.).
 * - Deduplicate against `JobApplication.urlHash` before calling Gemini scoring.
 * - Score fit (0..100) and draft tailored screening answers via Gemini 4 Hydrogen.
 * - Persist high-scoring matches (`>= minMatchScore`, up to `dailyMaxQueued`) and notify Telegram.
 *
 * @dependencies
 * - @/server/db/prisma: getPrisma
 * - ../cron-log-repository: recordCronRun
 * - ../mcp/firecrawl: scrapeUrlViaFirecrawl, searchWebViaFirecrawl
 * - ../provider-secret-service: resolveProviderKey, resolveTelegramSecret
 * - ../router/gemini-hydrogen: GEMINI_4_HYDROGEN_MODEL
 * - ../telegram-service: sendTelegramMessage, TelegramReplyMarkup
 * - ../usage-log: recordApiUsage
 * - ../voice-settings-repository: DEFAULT_JOB_SCOUT_CONFIG, getJarvisSettings
 * - ./domain-policy: validateCareerPageUrl
 *
 * @usedBy
 * - src/app/api/cron/jarvis/route.ts
 * - src/app/api/admin/schedules/route.ts
 * - src/app/api/admin/jobs/scout/route.ts
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { z } from "zod";
import { getPrisma } from "@/server/db/prisma";
import { recordCronRun } from "../cron-log-repository";
import { scrapeUrlViaFirecrawl, searchWebViaFirecrawl } from "../mcp/firecrawl";
import {
  resolveProviderKey,
  resolveTelegramSecret,
} from "../provider-secret-service";
import { GEMINI_4_HYDROGEN_MODEL } from "../router/gemini-hydrogen";
import {
  sendTelegramMessage,
  type TelegramReplyMarkup,
} from "../telegram-service";
import { recordApiUsage } from "../usage-log";
import {
  DEFAULT_JOB_SCOUT_CONFIG,
  getJarvisSettings,
  type JobScoutConfig,
} from "../voice-settings-repository";
import { validateCareerPageUrl } from "./domain-policy";

export const scoutScoreSchema = z.object({
  company: z.string().trim().min(1),
  role: z.string().trim().min(1),
  location: z.string().trim().optional().default("Remote / India"),
  compensationText: z.string().trim().nullable().optional(),
  matchScore: z.number().int().min(0).max(100),
  jdSummary: z.string().trim().min(10),
  draftAnswers: z.object({
    whyThisCompany: z.string().trim().default(""),
    threeLinePitch: z.string().trim().default(""),
    relevantExperienceHighlight: z.string().trim().default(""),
    workAuthorization: z.string().trim().default("Authorized in India"),
    noticePeriod: z.string().trim().default("Immediate / 2 weeks"),
  }),
});

export type ScoutScoredJob = z.infer<typeof scoutScoreSchema>;

export interface JobScoutDeps {
  forceRun?: boolean;
  skipCronLog?: boolean;
  configOverride?: JobScoutConfig;
  resumeSummaryOverride?: string | null;
  geminiKeyOverride?: string | null;
  searchFn?: (query: string) => Promise<string>;
  scrapeFn?: (url: string) => Promise<string | null>;
  scoreFn?: (input: {
    url: string;
    pageMarkdown: string;
    resumeSummary: string;
    targetRoles: string[];
  }) => Promise<ScoutScoredJob>;
  findExistingHashesFn?: (hashes: string[]) => Promise<Set<string>>;
  createJobFn?: (data: {
    company: string;
    role: string;
    sourceUrl: string;
    urlHash: string;
    atsPlatform: string;
    location: string;
    compensationText: string | null;
    matchScore: number;
    jdSummary: string;
    draftAnswersJson: ScoutScoredJob["draftAnswers"];
  }) => Promise<{ id: string }>;
  sendTelegramFn?: (
    text: string,
    replyMarkup?: TelegramReplyMarkup,
  ) => Promise<void>;
}

/**
 * Extracts HTTP(S) URLs cleanly from Firecrawl markdown/text responses.
 */
export function extractCandidateUrlsFromSearch(markdown: string): string[] {
  if (!markdown) return [];
  const matches = markdown.match(/https?:\/\/[^\s"'<>)\]]+/gi) ?? [];
  const unique = new Set<string>();
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;!?]+$/, "").trim();
    if (cleaned) unique.add(cleaned);
  }
  return Array.from(unique);
}

async function scoreJobPostingWithGemini(
  input: {
    url: string;
    pageMarkdown: string;
    resumeSummary: string;
    targetRoles: string[];
  },
  apiKey: string,
): Promise<ScoutScoredJob> {
  const startMs = performance.now();
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_4_HYDROGEN_MODEL}:generateContent`;

  const prompt = `Evaluate this job posting against Divyesh's resume and target roles (${input.targetRoles.join(", ")}). Return strict JSON:
{
  "company": "Company name",
  "role": "Exact role title",
  "location": "City or Remote",
  "compensationText": "Salary range string or null",
  "matchScore": 85,
  "jdSummary": "2-sentence summary of role, core stack, and seniority",
  "draftAnswers": {
    "whyThisCompany": "2-sentence tailored reason why Divyesh wants to join this team",
    "threeLinePitch": "Sharp 3-line pitch matching Divyesh's Next.js/AI/full-stack impact to the JD",
    "relevantExperienceHighlight": "Best concrete project or experience bullet from resume",
    "workAuthorization": "Authorized to work in India; open to remote global teams",
    "noticePeriod": "Available immediately / 2 weeks"
  }
}

Apply URL: ${input.url}
Candidate Resume:
${input.resumeSummary}

Scraped Career Posting (truncated to 7000 chars):
${input.pageMarkdown.slice(0, 7000)}`;

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json",
        thinkingConfig: { thinkingLevel: "MEDIUM" },
      },
    }),
  });

  const latencyMs = Math.round(performance.now() - startMs);
  if (!res.ok) {
    recordApiUsage({
      surface: "chat",
      operation: "completion",
      agentName: "JobScoutScorer",
      provider: "gemini",
      model: GEMINI_4_HYDROGEN_MODEL,
      thinkingLevel: "medium",
      latencyMs,
      statusCode: res.status,
      errorMessage: `HTTP ${res.status}`,
    });
    throw new Error(`Gemini Job Scout scoring failed (HTTP ${res.status}).`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
    };
  };

  recordApiUsage({
    surface: "chat",
    operation: "completion",
    agentName: "JobScoutScorer",
    provider: "gemini",
    model: GEMINI_4_HYDROGEN_MODEL,
    thinkingLevel: "medium",
    inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
    outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
    totalTokens: data.usageMetadata?.totalTokenCount ?? 0,
    latencyMs,
    statusCode: 200,
  });

  const rawText = (data.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "");

  return scoutScoreSchema.parse(JSON.parse(rawText));
}

export interface JobScoutResult {
  queuedCount: number;
  inspectedCount: number;
  rejectedPolicyCount: number;
  skippedDuplicateCount: number;
  belowScoreCount: number;
  skippedReason?: string;
}

export async function runCareerPageJobScout(
  deps?: JobScoutDeps,
): Promise<JobScoutResult> {
  const startMs = performance.now();
  const hasDbOverrides = Boolean(
    deps?.configOverride &&
    deps?.resumeSummaryOverride !== undefined &&
    deps?.findExistingHashesFn &&
    deps?.createJobFn,
  );
  const settings = hasDbOverrides
    ? null
    : await getJarvisSettings().catch(() => null);

  if (settings?.systemJobStates?.jobScoutPaused && !deps?.forceRun) {
    if (!deps?.skipCronLog) {
      await recordCronRun({
        jobKey: "system:job_scout",
        jobKind: "system",
        status: "skipped",
        summary: "Job Scout paused on /admin/schedules",
        latencyMs: Math.round(performance.now() - startMs),
      });
    }
    return {
      queuedCount: 0,
      inspectedCount: 0,
      rejectedPolicyCount: 0,
      skippedDuplicateCount: 0,
      belowScoreCount: 0,
      skippedReason: "paused",
    };
  }

  const config =
    deps?.configOverride ??
    settings?.jobScoutConfig ??
    DEFAULT_JOB_SCOUT_CONFIG;

  let resumeSummary = deps?.resumeSummaryOverride ?? "";
  if (deps?.resumeSummaryOverride === undefined) {
    const activeResume = await getPrisma()
      .resumeDocument.findFirst({
        where: { isActive: true },
        orderBy: { version: "desc" },
        select: { summaryText: true },
      })
      .catch(() => null);
    resumeSummary = activeResume?.summaryText ?? "";
  }

  if (!resumeSummary.trim()) {
    resumeSummary =
      "Full-Stack & AI Engineer (Next.js, React, TypeScript, LangGraph, PostgreSQL/pgvector, Node.js, Three.js).";
  }

  let geminiKey = deps?.geminiKeyOverride ?? null;
  if (!deps?.scoreFn && geminiKey === null) {
    geminiKey = await resolveProviderKey("gemini");
  }
  if (!deps?.scoreFn && !geminiKey) {
    if (!deps?.skipCronLog) {
      await recordCronRun({
        jobKey: "system:job_scout",
        jobKind: "system",
        status: "skipped",
        summary: "Skipped: GEMINI_API_KEY missing",
        latencyMs: Math.round(performance.now() - startMs),
      });
    }
    return {
      queuedCount: 0,
      inspectedCount: 0,
      rejectedPolicyCount: 0,
      skippedDuplicateCount: 0,
      belowScoreCount: 0,
      skippedReason: "missing_gemini_key",
    };
  }

  // Build targeted ATS queries that explicitly exclude job-board aggregators
  const rolesPart = config.targetRoles
    .slice(0, 4)
    .map((r) => `"${r}"`)
    .join(" OR ");
  const locationsPart = config.locations
    .slice(0, 3)
    .map((l) => `"${l}"`)
    .join(" OR ");
  const atsSites =
    "(site:boards.greenhouse.io OR site:jobs.lever.co OR site:jobs.ashbyhq.com OR site:jobs.smartrecruiters.com OR site:wellfound.com/jobs)";
  const searchQuery = `${atsSites} (${rolesPart}) (${locationsPart}) -site:linkedin.com -site:naukri.com -site:indeed.com -site:glassdoor.com -site:apna.co -site:internshala.com`;

  const searchMarkdown = deps?.searchFn
    ? await deps.searchFn(searchQuery)
    : await (async () => {
        const res = await searchWebViaFirecrawl(searchQuery, 10);
        return res.ok ? (res.content ?? "") : "";
      })();

  const rawUrls = extractCandidateUrlsFromSearch(searchMarkdown);
  const validCandidates: Array<{
    canonicalUrl: string;
    urlHash: string;
    atsPlatform: string;
  }> = [];
  let rejectedPolicyCount = 0;

  const seenHashes = new Set<string>();
  for (const url of rawUrls) {
    const check = validateCareerPageUrl(url);
    if (!check.allowed) {
      rejectedPolicyCount++;
      continue;
    }
    if (seenHashes.has(check.urlHash)) continue;
    seenHashes.add(check.urlHash);
    validCandidates.push({
      canonicalUrl: check.canonicalUrl,
      urlHash: check.urlHash,
      atsPlatform: check.atsPlatform,
    });
  }

  const existingHashes = deps?.findExistingHashesFn
    ? await deps.findExistingHashesFn(validCandidates.map((c) => c.urlHash))
    : await (async () => {
        if (validCandidates.length === 0) return new Set<string>();
        const rows = await getPrisma().jobApplication.findMany({
          where: { urlHash: { in: validCandidates.map((c) => c.urlHash) } },
          select: { urlHash: true },
        });
        return new Set(
          rows.map((r) => r.urlHash).filter((h): h is string => Boolean(h)),
        );
      })();

  const unseenCandidates = validCandidates.filter(
    (c) => !existingHashes.has(c.urlHash),
  );
  const skippedDuplicateCount =
    validCandidates.length - unseenCandidates.length;

  let queuedCount = 0;
  let inspectedCount = 0;
  let belowScoreCount = 0;

  const queuedIds: Array<{
    id: string;
    company: string;
    role: string;
    matchScore: number;
    atsPlatform: string;
    sourceUrl: string;
  }> = [];

  for (const candidate of unseenCandidates.slice(
    0,
    Math.min(config.dailyMaxQueued * 2, 16),
  )) {
    if (queuedCount >= config.dailyMaxQueued) break;
    inspectedCount++;

    try {
      const pageMarkdown = deps?.scrapeFn
        ? await deps.scrapeFn(candidate.canonicalUrl)
        : await (async () => {
            const scraped = await scrapeUrlViaFirecrawl(candidate.canonicalUrl);
            return scraped.ok ? (scraped.content ?? null) : null;
          })();

      if (!pageMarkdown || pageMarkdown.trim().length < 80) continue;

      const scored = deps?.scoreFn
        ? await deps.scoreFn({
            url: candidate.canonicalUrl,
            pageMarkdown,
            resumeSummary,
            targetRoles: config.targetRoles,
          })
        : await scoreJobPostingWithGemini(
            {
              url: candidate.canonicalUrl,
              pageMarkdown,
              resumeSummary,
              targetRoles: config.targetRoles,
            },
            geminiKey!,
          );

      if (scored.matchScore < config.minMatchScore) {
        belowScoreCount++;
        continue;
      }

      const created = deps?.createJobFn
        ? await deps.createJobFn({
            company: scored.company,
            role: scored.role,
            sourceUrl: candidate.canonicalUrl,
            urlHash: candidate.urlHash,
            atsPlatform: candidate.atsPlatform,
            location: scored.location,
            compensationText: scored.compensationText ?? null,
            matchScore: scored.matchScore,
            jdSummary: scored.jdSummary,
            draftAnswersJson: scored.draftAnswers,
          })
        : await getPrisma().jobApplication.create({
            data: {
              company: scored.company,
              role: scored.role,
              status: "saved",
              notes: `${scored.location} · Match ${scored.matchScore}%`,
              sourceUrl: candidate.canonicalUrl,
              urlHash: candidate.urlHash,
              atsPlatform: candidate.atsPlatform,
              location: scored.location,
              compensationText: scored.compensationText ?? null,
              matchScore: scored.matchScore,
              jdSummary: scored.jdSummary,
              draftAnswersJson: scored.draftAnswers,
              applyStatus: "queued",
            },
            select: { id: true },
          });

      queuedCount++;
      queuedIds.push({
        id: created.id,
        company: scored.company,
        role: scored.role,
        matchScore: scored.matchScore,
        atsPlatform: candidate.atsPlatform,
        sourceUrl: candidate.canonicalUrl,
      });
    } catch (err) {
      console.warn(
        `[JobScout] Failed inspecting ${candidate.canonicalUrl}:`,
        err,
      );
    }
  }

  // Send concise Telegram shortlist with Approve / Skip buttons for top queued matches
  if (queuedIds.length > 0) {
    const notifyFn =
      deps?.sendTelegramFn ??
      (async (text: string, replyMarkup?: TelegramReplyMarkup) => {
        const chatId = await resolveTelegramSecret("telegram_chat").catch(
          () => null,
        );
        if (!chatId) return;
        await sendTelegramMessage(chatId, text, undefined, { replyMarkup });
      });

    for (const q of queuedIds.slice(0, 5)) {
      const msg = `🎯 Job Scout (${q.matchScore}% match · ${q.atsPlatform})\n${q.role} at ${q.company}\n${q.sourceUrl}`;
      const markup: TelegramReplyMarkup = {
        inline_keyboard: [
          [
            {
              text: "✅ Approve Auto-Apply",
              callback_data: `job:approve:${q.id}`,
            },
            { text: "Skip", callback_data: `job:skip:${q.id}` },
          ],
        ],
      };
      await notifyFn(msg, markup).catch(() => {});
    }
  }

  if (!deps?.skipCronLog) {
    await recordCronRun({
      jobKey: "system:job_scout",
      jobKind: "system",
      status: "ok",
      summary: `Queued ${queuedCount} matches (inspected=${inspectedCount}, blocked=${rejectedPolicyCount}, deduped=${skippedDuplicateCount})`,
      latencyMs: Math.round(performance.now() - startMs),
    });
  }

  return {
    queuedCount,
    inspectedCount,
    rejectedPolicyCount,
    skippedDuplicateCount,
    belowScoreCount,
  };
}
