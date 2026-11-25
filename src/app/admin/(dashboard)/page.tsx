/**
 * @file page.tsx
 * @description Executive Overview dashboard for portfolio CMS and autonomous JARVIS operations.
 *              Displays a unified status plate with live arc ring and direct links into
 *              Center, Finance, and Keys, with quieter CMS summary counts below.
 *
 * @responsibilities
 * - Render PageHeader with executive branding.
 * - Display single JARVIS status plate with arc ring and interactive number links.
 * - Display quieter CMS count summary (Projects, Experience, Skills, Deployment).
 * - Remove legacy rocket emoji and duplicate card grids.
 *
 * @dependencies
 * - src/components/admin/page-header.tsx
 * - src/components/admin/arc-ring.tsx
 * - src/components/ui/button.tsx
 * - src/server/repositories/*
 * - src/server/jarvis/*
 *
 * @usedBy
 * - Next.js App Router (/admin)
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { connection } from "next/server";
import Link from "next/link";
import {
  ArrowRight,
  CheckCircle2,
  CreditCard,
  Key,
  ListTodo,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/admin/page-header";
import { ArcRing } from "@/components/admin/arc-ring";
import { listAllExperiences } from "@/server/repositories/experience.repository";
import {
  listAllMarqueeRows,
  listAllSkillGroups,
} from "@/server/repositories/skill.repository";
import { listAllProjects } from "@/server/repositories/project.repository";
import { listTasks } from "@/server/jarvis/task-repository";
import { getTodayHabitsOverview } from "@/server/jarvis/habit-repository";
import { getFinanceSummary } from "@/server/jarvis/finance-repository";
import { getProviderKeyStatus } from "@/server/jarvis/provider-secret-service";
import { formatINR } from "@/server/jarvis/money";
import { getApiUsageOverview } from "@/server/jarvis/usage-repository";
import { getServiceHealth } from "@/server/jarvis/service-health";
import { ApiUsagePlate } from "@/components/admin/api-usage-plate";
import type { UsageRange } from "@/server/jarvis/usage-aggregate";

function parseUsageRange(value: string | undefined): UsageRange {
  if (value === "today" || value === "all") return value;
  return "7d";
}

interface AdminOverviewPageProps {
  searchParams: Promise<{ usage?: string }>;
}

export default async function AdminOverviewPage({
  searchParams,
}: AdminOverviewPageProps) {
  await connection();
  const params = await searchParams;
  const usageRange = parseUsageRange(params.usage);

  let projectCount = 0;
  let publishedProjects = 0;
  let experienceCount = 0;
  let publishedExperiences = 0;
  let groupCount = 0;
  let rowCount = 0;

  let openTasksCount = 0;
  let habitsDoneCount = 0;
  let totalHabitsCount = 0;
  let remainingLoanRupees: number | null = null;
  let totalPrincipalRupees: number | null = null;
  let configuredKeysCount = 0;
  let apiUsage = null;
  let serviceHealth = null;

  try {
    const [
      projects,
      experiences,
      groups,
      rows,
      tasks,
      habits,
      finance,
      keyStatuses,
      usageOverview,
      healthSnapshot,
    ] = await Promise.all([
      listAllProjects().catch(() => []),
      listAllExperiences().catch(() => []),
      listAllSkillGroups().catch(() => []),
      listAllMarqueeRows().catch(() => []),
      listTasks({ status: "pending" }).catch(() => []),
      getTodayHabitsOverview().catch(() => []),
      getFinanceSummary().catch(() => null),
      getProviderKeyStatus().catch(() => []),
      getApiUsageOverview(usageRange).catch(() => null),
      getServiceHealth().catch(() => null),
    ]);

    projectCount = projects.length;
    publishedProjects = projects.filter((p) => p.isPublished).length;
    experienceCount = experiences.length;
    publishedExperiences = experiences.filter((e) => e.isPublished).length;
    groupCount = groups.length;
    rowCount = rows.length;

    openTasksCount = tasks.length;
    habitsDoneCount = habits.filter((h) => h.completedToday).length;
    totalHabitsCount = habits.length;
    remainingLoanRupees =
      finance && finance.loan.isConfigured
        ? finance.loan.remainingBalanceRupees
        : null;
    totalPrincipalRupees =
      finance && finance.loan.isConfigured
        ? finance.loan.totalPrincipalRupees
        : null;
    configuredKeysCount = keyStatuses.filter(
      (k) => k.source !== "missing",
    ).length;
    apiUsage = usageOverview;
    serviceHealth = healthSnapshot;
  } catch (err) {
    console.warn("[AdminOverview] Failed loading metric summaries:", err);
  }

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="SITE & SYSTEMS"
        title="Overview"
        description="One instrument, then the work: unified autonomous status and portfolio content management."
        actions={
          <Button
            asChild
            size="sm"
            variant="ghost"
            className="text-xs font-mono text-mute hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
          >
            <Link href="/" target="_blank" rel="noreferrer">
              View site ↗
            </Link>
          </Button>
        }
      />

      {/* Unified JARVIS Status Plate */}
      <section className="rounded-lg border border-line bg-surface/70 p-5 sm:p-6 space-y-6">
        <div className="flex items-center justify-between border-b border-line/60 pb-3">
          <div className="flex items-center gap-3">
            <ArcRing size="md" />
            <div>
              <h2 className="font-display text-base font-bold uppercase tracking-wider text-ink">
                Autonomous Status Plate
              </h2>
              <p className="text-[11px] font-mono text-mute">
                Real-time operational indicators with direct instrument routing
              </p>
            </div>
          </div>
          <Link
            href="/admin/settings"
            className="text-xs font-mono text-arc hover:text-arc/80 transition-colors hidden sm:flex items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-gold rounded"
          >
            <span>arc link · keys {configuredKeysCount}/4</span>
          </Link>
        </div>

        {/* 4 Interactive Metric Instruments */}
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4 lg:divide-x lg:divide-line/40">
          {/* 1. Open Tasks */}
          <Link
            href="/admin/jarvis"
            className="group block space-y-1 p-3 hover:bg-surface/50 rounded transition-colors focus-visible:outline-2 focus-visible:outline-gold"
          >
            <div className="flex items-center justify-between text-mute text-[11px] font-mono uppercase tracking-wider">
              <span>Open Tasks</span>
              <ListTodo className="size-3.5 text-arc group-hover:text-arc/80" />
            </div>
            <p className="font-display text-3xl font-black text-ink group-hover:text-gold transition-colors">
              {openTasksCount}
            </p>
            <p className="text-[11px] font-mono text-mute">
              Pending sprint execution
            </p>
          </Link>

          {/* 2. Today's Habits */}
          <Link
            href="/admin/jarvis"
            className="group block space-y-1 p-3 lg:pl-5 hover:bg-surface/50 rounded transition-colors focus-visible:outline-2 focus-visible:outline-gold"
          >
            <div className="flex items-center justify-between text-mute text-[11px] font-mono uppercase tracking-wider">
              <span>Today&apos;s Habits</span>
              <CheckCircle2 className="size-3.5 text-gold group-hover:text-gold/80" />
            </div>
            <p className="font-display text-3xl font-black text-ink group-hover:text-gold transition-colors">
              {totalHabitsCount > 0
                ? `${habitsDoneCount} / ${totalHabitsCount}`
                : "Unset"}
            </p>
            <p className="text-[11px] font-mono text-mute">
              {totalHabitsCount === 0
                ? "No habits defined"
                : habitsDoneCount === totalHabitsCount
                  ? "All completed"
                  : "In progress"}
            </p>
          </Link>

          {/* 3. Loan Principal */}
          <Link
            href="/admin/jarvis/finance"
            className="group block space-y-1 p-3 lg:pl-5 hover:bg-surface/50 rounded transition-colors focus-visible:outline-2 focus-visible:outline-gold"
          >
            <div className="flex items-center justify-between text-mute text-[11px] font-mono uppercase tracking-wider">
              <span>Loan Remaining</span>
              <CreditCard className="size-3.5 text-red group-hover:text-red/80" />
            </div>
            <p className="font-display text-3xl font-black text-ink group-hover:text-gold transition-colors">
              {remainingLoanRupees !== null
                ? formatINR(remainingLoanRupees)
                : "Unset"}
            </p>
            <p className="text-[11px] font-mono text-mute">
              {totalPrincipalRupees !== null
                ? `${formatINR(totalPrincipalRupees)} target principal`
                : "Set loan target in Center"}
            </p>
          </Link>

          {/* 4. AI Keys */}
          <Link
            href="/admin/settings"
            className="group block space-y-1 p-3 lg:pl-5 hover:bg-surface/50 rounded transition-colors focus-visible:outline-2 focus-visible:outline-gold"
          >
            <div className="flex items-center justify-between text-mute text-[11px] font-mono uppercase tracking-wider">
              <span>AI Keys</span>
              <Key className="size-3.5 text-arc group-hover:text-arc/80" />
            </div>
            <p className="font-display text-3xl font-black text-ink group-hover:text-gold transition-colors">
              {configuredKeysCount} / 4
            </p>
            <p className="text-[11px] font-mono text-mute">
              Groq · Gemini · Mistral · OpenRouter
            </p>
          </Link>
        </div>

        {/* Quick System Actions */}
        <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-line/40">
          <Button
            asChild
            size="sm"
            className="bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90 h-8 gap-1.5 focus-visible:outline-2 focus-visible:outline-gold"
          >
            <Link href="/admin/jarvis">
              Open Center <ArrowRight className="size-3" />
            </Link>
          </Button>
          <Button
            asChild
            size="sm"
            variant="ghost"
            className="border border-line text-xs font-mono h-8 hover:bg-surface/60 focus-visible:outline-2 focus-visible:outline-gold"
          >
            <Link href="/admin/jarvis/finance">Finance & Pipeline</Link>
          </Button>
          <Button
            asChild
            size="sm"
            variant="ghost"
            className="border border-line text-xs font-mono h-8 hover:bg-surface/60 focus-visible:outline-2 focus-visible:outline-gold"
          >
            <Link href="/admin/brain">Brain & Memory</Link>
          </Button>
          <Button
            asChild
            size="sm"
            variant="ghost"
            className="border border-line text-xs font-mono h-8 hover:bg-surface/60 focus-visible:outline-2 focus-visible:outline-gold"
          >
            <Link href="/admin/settings">Provider Keys</Link>
          </Button>
        </div>
      </section>

      {apiUsage && serviceHealth ? (
        <ApiUsagePlate
          health={serviceHealth}
          usage={apiUsage}
          activeRange={usageRange}
        />
      ) : null}

      {/* Quieter CMS Row */}
      <section className="rounded-lg border border-line/60 bg-surface/30 p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-line/40 pb-2.5">
          <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-mute">
            Portfolio Content Management
          </span>
          <span className="text-[10px] font-mono text-mute">
            Neon Postgres · Prisma 7
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono">
          <Link
            href="/admin/projects"
            className="p-3 bg-surface/40 hover:bg-surface/70 rounded transition-colors border border-line/30 focus-visible:outline-2 focus-visible:outline-gold"
          >
            <span className="text-mute block text-[11px]">Projects</span>
            <span className="text-ink font-bold text-lg">{projectCount}</span>
            <span className="text-mute text-[10px] block">
              ({publishedProjects} published)
            </span>
          </Link>
          <Link
            href="/admin/experience"
            className="p-3 bg-surface/40 hover:bg-surface/70 rounded transition-colors border border-line/30 focus-visible:outline-2 focus-visible:outline-gold"
          >
            <span className="text-mute block text-[11px]">Experience</span>
            <span className="text-ink font-bold text-lg">
              {experienceCount}
            </span>
            <span className="text-mute text-[10px] block">
              ({publishedExperiences} published)
            </span>
          </Link>
          <Link
            href="/admin/skills"
            className="p-3 bg-surface/40 hover:bg-surface/70 rounded transition-colors border border-line/30 focus-visible:outline-2 focus-visible:outline-gold"
          >
            <span className="text-mute block text-[11px]">Skill Groups</span>
            <span className="text-ink font-bold text-lg">{groupCount}</span>
            <span className="text-mute text-[10px] block">
              ({rowCount} marquee rows)
            </span>
          </Link>
          <div className="p-3 bg-surface/20 rounded border border-line/20">
            <span className="text-mute block text-[11px]">Deployment</span>
            <span className="text-gold font-bold text-sm block mt-0.5">
              Vercel + Neon
            </span>
            <span className="text-mute text-[10px] block">
              SSR & Crons Active
            </span>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          <Button
            asChild
            size="sm"
            variant="ghost"
            className="border border-line text-xs font-mono h-7 text-mute hover:text-ink hover:bg-surface/60 focus-visible:outline-2 focus-visible:outline-gold"
          >
            <Link href="/admin/projects">Edit Projects</Link>
          </Button>
          <Button
            asChild
            size="sm"
            variant="ghost"
            className="border border-line text-xs font-mono h-7 text-mute hover:text-ink hover:bg-surface/60 focus-visible:outline-2 focus-visible:outline-gold"
          >
            <Link href="/admin/experience">Edit Experience</Link>
          </Button>
          <Button
            asChild
            size="sm"
            variant="ghost"
            className="border border-line text-xs font-mono h-7 text-mute hover:text-ink hover:bg-surface/60 focus-visible:outline-2 focus-visible:outline-gold"
          >
            <Link href="/admin/skills">Edit Skills</Link>
          </Button>
        </div>
      </section>
    </div>
  );
}
