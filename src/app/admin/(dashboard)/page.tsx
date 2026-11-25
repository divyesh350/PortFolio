/**
 * @file page.tsx
 * @description Executive Overview dashboard (/admin) built with the quiet rounded metric-card system.
 *              Displays personal greeting, usage range pills, gold Open Center action,
 *              5 linked metric cards with inline SVG sparklines, wide Activity chart + right rail
 *              (median latency & service alerts), and a slim CMS summary footer row.
 *
 * @responsibilities
 * - Load operational counts, service health, API usage, and CMS counts on the server.
 * - Render 5 clickable metric cards linking to Center, Finance, and Keys.
 * - Render ApiUsagePlate (Activity chart + Right rail).
 * - Render slim CMS count strip at the bottom.
 *
 * @dependencies
 * - src/config/personal-info.ts
 * - src/components/admin/api-usage-plate.tsx
 * - src/components/admin/metric-sparkline.tsx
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
  Activity,
  ArrowRight,
  CheckCircle2,
  CreditCard,
  Key,
  ListTodo,
} from "lucide-react";
import { ApiUsagePlate } from "@/components/admin/api-usage-plate";
import { MetricSparkline } from "@/components/admin/metric-sparkline";
import { Button } from "@/components/ui/button";
import { PERSONAL_INFO } from "@/config/personal-info";
import { getFinanceSummary } from "@/server/jarvis/finance-repository";
import { getTodayHabitsOverview } from "@/server/jarvis/habit-repository";
import { formatINR } from "@/server/jarvis/money";
import {
  getIntegrationSettingsStatus,
  getProviderKeyStatus,
} from "@/server/jarvis/provider-secret-service";
import { getServiceHealth } from "@/server/jarvis/service-health";
import { getTodayTasksSummary } from "@/server/jarvis/task-repository";
import type { UsageRange } from "@/server/jarvis/usage-aggregate";
import { getApiUsageOverview } from "@/server/jarvis/usage-repository";
import { listAllExperiences } from "@/server/repositories/experience.repository";
import { listAllProjects } from "@/server/repositories/project.repository";
import {
  listAllMarqueeRows,
  listAllSkillGroups,
} from "@/server/repositories/skill.repository";

function parseUsageRange(value: string | undefined): UsageRange {
  if (value === "today" || value === "all") return value;
  return "7d";
}

const RANGE_OPTIONS: Array<{ value: UsageRange; label: string }> = [
  { value: "today", label: "Today" },
  { value: "7d", label: "7d" },
  { value: "all", label: "All" },
];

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
  let completedTasksCount = 0;
  let taskSparkline = [0, 0];

  let habitsDoneCount = 0;
  let totalHabitsCount = 0;
  let habitSparkline = [0, 0];

  let loanPercentCleared: number | null = null;
  let remainingLoanRupees: number | null = null;
  let loanSparkline = [0, 0];

  let configuredAiKeysCount = 0;
  let configuredExtraKeysCount = 0;
  let keySparkline = [0, 0, 0, 0];

  let apiHealthLive = 0;
  let apiHealthTotal = 0;
  let healthSparkline = [0, 0];

  let apiUsage = null;
  let serviceHealth = null;

  try {
    const [
      projects,
      experiences,
      groups,
      rows,
      tasksSummary,
      habits,
      finance,
      keyStatuses,
      integrationStatuses,
      usageOverview,
      healthSnapshot,
    ] = await Promise.all([
      listAllProjects().catch(() => []),
      listAllExperiences().catch(() => []),
      listAllSkillGroups().catch(() => []),
      listAllMarqueeRows().catch(() => []),
      getTodayTasksSummary().catch(() => ({
        pendingCount: 0,
        completedCount: 0,
        tasks: [],
      })),
      getTodayHabitsOverview().catch(() => []),
      getFinanceSummary().catch(() => null),
      getProviderKeyStatus().catch(() => []),
      getIntegrationSettingsStatus().catch(() => null),
      getApiUsageOverview(usageRange).catch(() => null),
      getServiceHealth().catch(() => null),
    ]);

    projectCount = projects.length;
    publishedProjects = projects.filter((p) => p.isPublished).length;
    experienceCount = experiences.length;
    publishedExperiences = experiences.filter((e) => e.isPublished).length;
    groupCount = groups.length;
    rowCount = rows.length;

    openTasksCount = tasksSummary.pendingCount;
    completedTasksCount = tasksSummary.completedCount;
    const priorityWeights = tasksSummary.tasks
      .slice(0, 8)
      .map((t) =>
        t.status === "completed"
          ? 1
          : t.priority === "urgent"
            ? 4
            : t.priority === "high"
              ? 3
              : 2,
      );
    taskSparkline =
      priorityWeights.length >= 2
        ? priorityWeights
        : [completedTasksCount, openTasksCount];

    habitsDoneCount = habits.filter((h) => h.completedToday).length;
    totalHabitsCount = habits.length;
    const streaks = habits.map((h) => h.streak + (h.completedToday ? 1 : 0));
    habitSparkline =
      streaks.length >= 2 ? streaks : [habitsDoneCount, totalHabitsCount];

    if (finance && finance.loan.isConfigured) {
      loanPercentCleared = finance.loan.percentPaid;
      remainingLoanRupees = finance.loan.remainingBalanceRupees;
      loanSparkline = [
        finance.monthly.loanPaymentsRupees,
        finance.loan.totalPaidRupees,
        finance.loan.remainingBalanceRupees ?? 0,
      ];
    }

    configuredAiKeysCount = keyStatuses.filter(
      (k) => k.source !== "missing",
    ).length;
    if (integrationStatuses) {
      configuredExtraKeysCount = Object.values(integrationStatuses).filter(
        (s) => s.source !== "missing",
      ).length;
    }
    keySparkline = keyStatuses.map((k) => (k.source === "missing" ? 0 : 1));

    if (healthSnapshot) {
      apiHealthTotal = healthSnapshot.services.length;
      apiHealthLive = healthSnapshot.services.filter(
        (s) => s.state === "live" || s.state === "keyless",
      ).length;
      healthSparkline = healthSnapshot.services.map((s) =>
        s.state === "live" || s.state === "keyless"
          ? 2
          : s.state === "down" || s.state === "webhook_off"
            ? 0
            : 1,
      );
    }

    apiUsage = usageOverview;
    serviceHealth = healthSnapshot;
  } catch (err) {
    console.warn("[AdminOverview] Failed loading metric summaries:", err);
  }

  return (
    <div className="space-y-6">
      {/* Header: Title + Greeting + Range Pills + Gold Open Center CTA */}
      <header className="flex flex-col gap-4 border-b border-line pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <p className="text-[11px] font-mono uppercase tracking-[0.25em] text-gold">
            Welcome back, {PERSONAL_INFO.identity.firstName}
          </p>
          <h1 className="font-display text-4xl sm:text-5xl font-bold uppercase tracking-tight text-ink">
            Overview
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <nav
            aria-label="Activity range"
            className="inline-flex items-center rounded-lg border border-line bg-surface/70 p-0.5"
          >
            {RANGE_OPTIONS.map((opt) => {
              const active = usageRange === opt.value;
              return (
                <Link
                  key={opt.value}
                  href={
                    opt.value === "7d" ? "/admin" : `/admin?usage=${opt.value}`
                  }
                  className={`rounded-md px-2.5 py-1 text-xs font-mono transition-colors focus-visible:outline-2 focus-visible:outline-gold ${
                    active
                      ? "bg-gold/15 text-gold font-bold"
                      : "text-mute hover:text-ink"
                  }`}
                >
                  {opt.label}
                </Link>
              );
            })}
          </nav>

          <Button
            asChild
            size="sm"
            className="rounded-lg bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90 h-8 px-3.5 gap-1.5"
          >
            <Link href="/admin/jarvis">
              Open Center <ArrowRight className="size-3.5" aria-hidden="true" />
            </Link>
          </Button>
        </div>
      </header>

      {/* Five Metric Cards */}
      <section
        aria-label="Key operational metrics"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5"
      >
        {/* 1. Open Tasks */}
        <Link
          href="/admin/jarvis"
          className="group block rounded-xl focus-visible:outline-2 focus-visible:outline-gold"
        >
          <article className="h-full rounded-xl border border-line bg-surface/80 p-4 space-y-2.5 transition-colors group-hover:border-arc/50">
            <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-mute">
              <span>Open Tasks</span>
              <ListTodo className="size-3.5 text-arc" aria-hidden="true" />
            </div>
            <p className="font-display text-3xl font-black text-ink group-hover:text-arc transition-colors">
              {openTasksCount}
            </p>
            <MetricSparkline values={taskSparkline} className="text-arc" />
            <p className="text-[11px] font-mono text-mute truncate">
              {completedTasksCount} completed recently
            </p>
          </article>
        </Link>

        {/* 2. Habits Done Today */}
        <Link
          href="/admin/jarvis"
          className="group block rounded-xl focus-visible:outline-2 focus-visible:outline-gold"
        >
          <article className="h-full rounded-xl border border-line bg-surface/80 p-4 space-y-2.5 transition-colors group-hover:border-gold/50">
            <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-mute">
              <span>Habits Today</span>
              <CheckCircle2 className="size-3.5 text-gold" aria-hidden="true" />
            </div>
            <p className="font-display text-3xl font-black text-ink group-hover:text-gold transition-colors">
              {totalHabitsCount > 0
                ? `${habitsDoneCount}/${totalHabitsCount}`
                : "Unset"}
            </p>
            <MetricSparkline values={habitSparkline} className="text-gold" />
            <p className="text-[11px] font-mono text-mute truncate">
              {totalHabitsCount === 0
                ? "Define habits in Center"
                : habitsDoneCount === totalHabitsCount
                  ? "All done today"
                  : "In progress today"}
            </p>
          </article>
        </Link>

        {/* 3. Loan Cleared */}
        <Link
          href="/admin/jarvis/finance"
          className="group block rounded-xl focus-visible:outline-2 focus-visible:outline-gold"
        >
          <article className="h-full rounded-xl border border-line bg-surface/80 p-4 space-y-2.5 transition-colors group-hover:border-gold/50">
            <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-mute">
              <span>Loan Cleared</span>
              <CreditCard className="size-3.5 text-red" aria-hidden="true" />
            </div>
            <p className="font-display text-3xl font-black text-ink group-hover:text-gold transition-colors tabular-nums">
              {loanPercentCleared !== null ? `${loanPercentCleared}%` : "Unset"}
            </p>
            <MetricSparkline values={loanSparkline} className="text-red" />
            <p className="text-[11px] font-mono text-mute truncate tabular-nums">
              {remainingLoanRupees !== null
                ? `${formatINR(remainingLoanRupees)} remaining`
                : "Set loan target in Center"}
            </p>
          </article>
        </Link>

        {/* 4. API Health */}
        <Link
          href="/admin/settings"
          className="group block rounded-xl focus-visible:outline-2 focus-visible:outline-gold"
        >
          <article className="h-full rounded-xl border border-line bg-surface/80 p-4 space-y-2.5 transition-colors group-hover:border-arc/50">
            <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-mute">
              <span>API Health</span>
              <Activity className="size-3.5 text-arc" aria-hidden="true" />
            </div>
            <p className="font-display text-3xl font-black text-ink group-hover:text-arc transition-colors">
              {apiHealthTotal > 0 ? `${apiHealthLive}/${apiHealthTotal}` : "—"}
            </p>
            <MetricSparkline values={healthSparkline} className="text-arc" />
            <p className="text-[11px] font-mono text-mute truncate">
              Live &amp; keyless endpoints
            </p>
          </article>
        </Link>

        {/* 5. Configured Keys */}
        <Link
          href="/admin/settings"
          className="group block rounded-xl focus-visible:outline-2 focus-visible:outline-gold"
        >
          <article className="h-full rounded-xl border border-line bg-surface/80 p-4 space-y-2.5 transition-colors group-hover:border-gold/50">
            <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-mute">
              <span>Configured Keys</span>
              <Key className="size-3.5 text-gold" aria-hidden="true" />
            </div>
            <p className="font-display text-3xl font-black text-ink group-hover:text-gold transition-colors">
              {configuredAiKeysCount}/4
            </p>
            <MetricSparkline values={keySparkline} className="text-gold" />
            <p className="text-[11px] font-mono text-mute truncate">
              LLM keys · +{configuredExtraKeysCount} voice/search
            </p>
          </article>
        </Link>
      </section>

      {/* Main Activity Chart + Right Rail */}
      {apiUsage && serviceHealth ? (
        <ApiUsagePlate
          health={serviceHealth}
          usage={apiUsage}
          activeRange={usageRange}
        />
      ) : null}

      {/* Slim CMS Footer Row */}
      <footer className="rounded-xl border border-line/70 bg-surface/40 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
        <span className="text-[10px] uppercase tracking-widest text-mute">
          Portfolio CMS
        </span>
        <div className="flex flex-wrap items-center gap-4">
          <Link
            href="/admin/projects"
            className="text-ink-soft hover:text-gold transition-colors"
          >
            Projects <strong className="text-ink">{projectCount}</strong>{" "}
            <span className="text-mute">({publishedProjects} live)</span>
          </Link>
          <Link
            href="/admin/experience"
            className="text-ink-soft hover:text-gold transition-colors"
          >
            Experience <strong className="text-ink">{experienceCount}</strong>{" "}
            <span className="text-mute">({publishedExperiences} live)</span>
          </Link>
          <Link
            href="/admin/skills"
            className="text-ink-soft hover:text-gold transition-colors"
          >
            Skills <strong className="text-ink">{groupCount}</strong>{" "}
            <span className="text-mute">({rowCount} rows)</span>
          </Link>
          <span className="text-mute hidden sm:inline">
            Neon Postgres · Vercel
          </span>
        </div>
      </footer>
    </div>
  );
}
