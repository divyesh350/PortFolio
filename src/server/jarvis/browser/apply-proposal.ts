/**
 * @file apply-proposal.ts
 * @description Queues a browser application plan. Approving the proposal is what
 *              creates a BrowserSession. This module never opens a browser.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import {
  createProposal,
  type JarvisProposalRecord,
} from "../proposal-repository";
import { getJarvisSettings } from "../voice-settings-repository";
import { draftApplyAnswers, type DraftedAnswers } from "./answer-drafter";
import {
  classifyApplySite,
  evaluateApplyPolicy,
  istYearMonth,
  startOfIstDay,
  type BrowserSiteConfigRecord,
} from "./site-policy";

interface ApplyPrisma {
  browserSiteConfig?: {
    findMany(args?: unknown): Promise<BrowserSiteConfigRecord[]>;
  };
  siteConnection?: {
    findUnique(args: { where: { site: string } }): Promise<{
      site: string;
      loginState: string;
      expiresAt: Date | null;
    } | null>;
  };
  browserSession?: {
    count(args: unknown): Promise<number>;
    findMany(args: unknown): Promise<Array<{ unitsEstimate: number | null }>>;
    create?(args: unknown): Promise<unknown>;
  };
  jobApplication?: {
    findUnique(args: unknown): Promise<{
      id: string;
      company: string;
      role: string;
      sourceUrl: string | null;
      draftAnswersJson: unknown;
    } | null>;
  };
  jarvisProposal?: {
    findFirst(args: unknown): Promise<unknown>;
    create(
      args: unknown,
    ): Promise<{ id: string; summary: string; kind: string }>;
  };
}

export interface ProposeBrowserApplicationInput {
  sourceUrl?: string;
  jobApplicationId?: string;
  company?: string;
  role?: string;
  instruction?: string;
}

export async function proposeBrowserApplication(
  input: ProposeBrowserApplicationInput,
  deps?: {
    prisma?: ApplyPrisma;
    draft?: (known: unknown) => Promise<DraftedAnswers>;
    now?: Date;
  },
): Promise<
  | {
      proposed: true;
      proposalId: string;
      summary: string;
      proposal: JarvisProposalRecord;
    }
  | { proposed: false; error: string }
> {
  const prisma = deps?.prisma;
  const now = deps?.now ?? new Date();
  const settings = await getJarvisSettings(
    prisma as unknown as Parameters<typeof getJarvisSettings>[0],
  );
  let sourceUrl = input.sourceUrl?.trim() || "";
  let company = input.company?.trim() || "";
  let role = input.role?.trim() || "";
  let knownAnswers: unknown = null;
  const jobApplicationId = input.jobApplicationId?.trim() || "";

  if (jobApplicationId && prisma?.jobApplication?.findUnique) {
    const job = await prisma.jobApplication.findUnique({
      where: { id: jobApplicationId },
    });
    if (!job)
      return { proposed: false, error: "That job application was not found." };
    sourceUrl = sourceUrl || job.sourceUrl || "";
    company = company || job.company;
    role = role || job.role;
    knownAnswers = job.draftAnswersJson;
  }
  if (!sourceUrl) {
    return {
      proposed: false,
      error: "A job URL is required before a browser plan can be queued.",
    };
  }

  const sites = prisma?.browserSiteConfig?.findMany
    ? await prisma.browserSiteConfig.findMany()
    : [];
  const classified = classifyApplySite(sourceUrl);
  const dayStart = startOfIstDay(now);
  const sessionsStartedToday =
    classified.site && prisma?.browserSession?.count
      ? await prisma.browserSession.count({
          where: {
            site: classified.site,
            startedAt: { gte: dayStart },
            status: { not: "cancelled" },
          },
        })
      : 0;
  const monthRows = prisma?.browserSession?.findMany
    ? await prisma.browserSession.findMany({
        where: {
          startedAt: {
            gte: new Date(`${istYearMonth(now)}-01T00:00:00+05:30`),
          },
        },
      })
    : [];
  const unitsUsedThisMonth = monthRows.reduce(
    (sum, row) => sum + (row.unitsEstimate ?? 0),
    0,
  );
  const decision = evaluateApplyPolicy({
    rawUrl: sourceUrl,
    settings: {
      browserKillSwitch: settings.browserKillSwitch ?? false,
      browserMonthlyUnitCap: settings.browserMonthlyUnitCap ?? 15000,
      browserSessionMinutes: settings.browserSessionMinutes ?? 10,
    },
    sites,
    sessionsStartedToday,
    unitsUsedThisMonth,
  });
  if (!decision.ok || !decision.site || !decision.canonicalUrl) {
    return {
      proposed: false,
      error: decision.reason || "This application cannot be queued.",
    };
  }

  // Pre-flight login check for portals requiring authentication before spending browser minutes
  if (decision.site !== "ats" && prisma?.siteConnection?.findUnique) {
    const conn = await prisma.siteConnection
      .findUnique({ where: { site: decision.site } })
      .catch(() => null);
    const expired =
      conn?.expiresAt !== null &&
      conn?.expiresAt !== undefined &&
      new Date(conn.expiresAt).getTime() <= now.getTime();
    if (!conn || conn.loginState !== "verified" || expired) {
      return {
        proposed: false,
        error: `${decision.site} login is ${expired ? "expired" : "not verified"}. Reconnect on Settings → Browser Logins before starting a browser session.`,
      };
    }
  }

  const drafted = deps?.draft
    ? await deps.draft(knownAnswers)
    : await draftApplyAnswers({
        company,
        role,
        knownAnswers,
        questions: input.instruction ? [input.instruction] : [],
      });

  const summary =
    `Review browser plan for ${company || decision.site} ${role || ""}. Site ${decision.site}, ${decision.provider}, ${decision.unitsEstimate ?? 0} units, ${decision.capRemaining ?? 0} left today.`
      .replace(/\s+/g, " ")
      .trim();

  const { proposal } = await createProposal(
    {
      source: "chat",
      kind: "browser_apply_plan",
      summary,
      payload: {
        sourceUrl: decision.canonicalUrl,
        site: decision.site,
        mode: decision.mode,
        provider: decision.provider,
        profileName: decision.profileName,
        allowedHosts: decision.allowedHosts,
        company,
        role,
        jobApplicationId: jobApplicationId || null,
        answers: drafted.answers,
        unknownQuestions: drafted.unknownQuestions,
        unitsEstimate: decision.unitsEstimate,
        capRemaining: decision.capRemaining,
      },
    },
    prisma as unknown as Parameters<typeof createProposal>[1],
  );

  return {
    proposed: true,
    proposalId: proposal.id,
    summary: proposal.summary,
    proposal,
  };
}
