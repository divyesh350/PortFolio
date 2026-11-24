/**
 * @file page.tsx
 * @description Executive Overview dashboard for portfolio CMS and autonomous JARVIS operations.
 *              Displays CMS entity counters alongside real-time JARVIS metrics (open tasks,
 *              habits completed today, remaining debt balance, and configured AI provider keys).
 *
 * @responsibilities
 * - Render PageHeader with executive branding.
 * - Display CMS entity counters (Projects, Experience, Skills, Marquee rows, Deployment).
 * - Display JARVIS operational strip (Tasks, Habits, Loan, Keys).
 * - Provide direct quick-action buttons into Site and JARVIS administration modules.
 *
 * @dependencies
 * - src/components/admin/page-header.tsx
 * - src/components/ui/card.tsx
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
import { ArrowRight, Bot, CheckCircle2, CreditCard, Key, ListTodo } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/admin/page-header";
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
import { formatINR } from "@/server/jarvis/life-targets";

export default async function AdminOverviewPage() {
  await connection();
  let projectCount = 0;
  let publishedProjects = 0;
  let experienceCount = 0;
  let publishedExperiences = 0;
  let groupCount = 0;
  let rowCount = 0;

  let openTasksCount = 0;
  let habitsDoneCount = 0;
  let totalHabitsCount = 5;
  let remainingLoanRupees = 66000;
  let configuredKeysCount = 0;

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
    ] = await Promise.all([
      listAllProjects().catch(() => []),
      listAllExperiences().catch(() => []),
      listAllSkillGroups().catch(() => []),
      listAllMarqueeRows().catch(() => []),
      listTasks({ status: "pending" }).catch(() => []),
      getTodayHabitsOverview().catch(() => []),
      getFinanceSummary().catch(() => null),
      getProviderKeyStatus().catch(() => []),
    ]);

    projectCount = projects.length;
    publishedProjects = projects.filter((p) => p.isPublished).length;
    experienceCount = experiences.length;
    publishedExperiences = experiences.filter((e) => e.isPublished).length;
    groupCount = groups.length;
    rowCount = rows.length;

    openTasksCount = tasks.length;
    habitsDoneCount = habits.filter((h) => h.completedToday).length;
    totalHabitsCount = habits.length || 5;
    remainingLoanRupees = finance ? finance.loan.remainingBalanceRupees : 66000;
    configuredKeysCount = keyStatuses.filter((k) => k.source !== "missing").length;
  } catch (err) {
    console.warn("[AdminOverview] Failed loading metric summaries:", err);
  }

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="SYSTEM & OPERATIONS"
        title="Executive Overview"
        description="Unified operations center for public portfolio CMS content and autonomous JARVIS co-pilot systems."
        actions={
          <Button asChild size="sm" variant="ghost" className="text-xs font-mono text-mute hover:text-ink">
            <Link href="/" target="_blank" rel="noreferrer">
              View live site ↗
            </Link>
          </Button>
        }
      />

      {/* JARVIS Operational Strip */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Bot className="size-4 text-gold" />
          <h2 className="font-display text-sm font-bold uppercase tracking-wider text-ink">
            JARVIS Autonomous Systems
          </h2>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Card className="border-line p-4 space-y-1 bg-surface/50 hover:border-gold/50 transition-colors">
            <div className="flex items-center justify-between text-mute">
              <span className="text-[11px] font-mono uppercase">Open Tasks</span>
              <ListTodo className="size-3.5 text-arc" />
            </div>
            <p className="font-display text-2xl font-black text-ink">
              {openTasksCount}
            </p>
            <p className="text-[11px] font-mono text-mute">Pending sprint execution</p>
          </Card>

          <Card className="border-line p-4 space-y-1 bg-surface/50 hover:border-gold/50 transition-colors">
            <div className="flex items-center justify-between text-mute">
              <span className="text-[11px] font-mono uppercase">Today&apos;s Habits</span>
              <CheckCircle2 className="size-3.5 text-gold" />
            </div>
            <p className="font-display text-2xl font-black text-ink">
              {habitsDoneCount} / {totalHabitsCount}
            </p>
            <p className="text-[11px] font-mono text-mute">
              {habitsDoneCount === totalHabitsCount ? "All completed 🚀" : "In progress"}
            </p>
          </Card>

          <Card className="border-line p-4 space-y-1 bg-surface/50 hover:border-gold/50 transition-colors">
            <div className="flex items-center justify-between text-mute">
              <span className="text-[11px] font-mono uppercase">Loan Principal</span>
              <CreditCard className="size-3.5 text-red" />
            </div>
            <p className="font-display text-2xl font-black text-ink">
              {formatINR(remainingLoanRupees)}
            </p>
            <p className="text-[11px] font-mono text-mute">Remaining debt balance</p>
          </Card>

          <Card className="border-line p-4 space-y-1 bg-surface/50 hover:border-gold/50 transition-colors">
            <div className="flex items-center justify-between text-mute">
              <span className="text-[11px] font-mono uppercase">AI Keys</span>
              <Key className="size-3.5 text-gold" />
            </div>
            <p className="font-display text-2xl font-black text-ink">
              {configuredKeysCount} / 3
            </p>
            <p className="text-[11px] font-mono text-mute">Groq, Gemini, OpenRouter</p>
          </Card>
        </div>

        <div className="flex flex-wrap gap-2.5 pt-1">
          <Button asChild size="sm" className="bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90 h-8 gap-1">
            <Link href="/admin/jarvis">
              Open Command Center <ArrowRight className="size-3" />
            </Link>
          </Button>
          <Button asChild size="sm" variant="ghost" className="border border-line text-xs font-mono h-8">
            <Link href="/admin/jarvis/finance">Finance & Pipeline</Link>
          </Button>
          <Button asChild size="sm" variant="ghost" className="border border-line text-xs font-mono h-8">
            <Link href="/admin/brain">Brain & Memory</Link>
          </Button>
          <Button asChild size="sm" variant="ghost" className="border border-line text-xs font-mono h-8">
            <Link href="/admin/settings">Configure Keys</Link>
          </Button>
        </div>
      </section>

      {/* Site CMS Overview */}
      <section className="space-y-3 pt-2">
        <h2 className="font-display text-sm font-bold uppercase tracking-wider text-ink">
          Site Content Management
        </h2>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          <Card className="border-line p-4 space-y-1 bg-surface/50">
            <p className="text-[11px] font-mono text-mute uppercase">Projects</p>
            <p className="font-display text-2xl font-black text-ink">{projectCount}</p>
            <p className="text-[11px] font-mono text-mute">{publishedProjects} published</p>
          </Card>

          <Card className="border-line p-4 space-y-1 bg-surface/50">
            <p className="text-[11px] font-mono text-mute uppercase">Experience</p>
            <p className="font-display text-2xl font-black text-ink">{experienceCount}</p>
            <p className="text-[11px] font-mono text-mute">{publishedExperiences} published</p>
          </Card>

          <Card className="border-line p-4 space-y-1 bg-surface/50">
            <p className="text-[11px] font-mono text-mute uppercase">Skill Groups</p>
            <p className="font-display text-2xl font-black text-ink">{groupCount}</p>
            <p className="text-[11px] font-mono text-mute">Domain categories</p>
          </Card>

          <Card className="border-line p-4 space-y-1 bg-surface/50">
            <p className="text-[11px] font-mono text-mute uppercase">Marquee Rows</p>
            <p className="font-display text-2xl font-black text-ink">{rowCount}</p>
            <p className="text-[11px] font-mono text-mute">Interactive streams</p>
          </Card>

          <Card className="border-line p-4 space-y-1 bg-surface/50">
            <p className="text-[11px] font-mono text-mute uppercase">Deployment</p>
            <p className="text-sm font-mono font-bold text-ink mt-1">Vercel + Neon</p>
            <p className="text-[11px] font-mono text-mute">Serverless Postgres</p>
          </Card>
        </div>

        <div className="flex flex-wrap gap-2.5 pt-1">
          <Button asChild size="sm" variant="primary" className="h-8 text-xs font-mono">
            <Link href="/admin/projects">Manage Projects</Link>
          </Button>
          <Button asChild size="sm" variant="ghost" className="border border-line text-xs font-mono h-8">
            <Link href="/admin/experience">Manage Experience</Link>
          </Button>
          <Button asChild size="sm" variant="ghost" className="border border-line text-xs font-mono h-8">
            <Link href="/admin/skills">Manage Skills</Link>
          </Button>
        </div>
      </section>
    </div>
  );
}
