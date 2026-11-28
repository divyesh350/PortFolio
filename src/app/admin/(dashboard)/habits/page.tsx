/**
 * @file page.tsx
 * @description Placeholder shell page for /admin/habits so the LIFE OS rail link never 404s
 *              ahead of the Milestone 3 Habit Studio rollout.
 *
 * @responsibilities
 * - Enforce admin authentication via requireAdminSession().
 * - Render standardized PageHeader and Milestone 3 preview status card.
 *
 * @dependencies
 * - next/link: Link
 * - src/server/auth/session.ts: requireAdminSession
 * - src/components/admin/page-header.tsx: PageHeader
 * - src/components/ui/button.tsx: Button
 *
 * @usedBy
 * - Next.js App Router (/admin/habits)
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import Link from "next/link";
import { CalendarCheck2 } from "lucide-react";
import { PageHeader } from "@/components/admin/page-header";
import { Button } from "@/components/ui/button";
import { requireAdminSession } from "@/server/auth/session";

export const metadata = {
  title: "Habits | JARVIS Life OS",
};

export default async function AdminHabitsPage() {
  await requireAdminSession();

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="LIFE OS"
        title="Habits"
        description="Weekly check-in matrix, 90-day consistency heatmap, and cadence tracking."
      />

      <section className="rounded-xl border border-line bg-surface/80 p-6 space-y-4">
        <div className="flex items-start gap-3">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-gold/30 bg-gold/10 text-gold">
            <CalendarCheck2 className="size-4" aria-hidden="true" />
          </span>
          <div className="space-y-1.5">
            <h2 className="font-display text-xl font-bold uppercase tracking-tight text-ink">
              Habit Studio Arrives in Milestone 3
            </h2>
            <p className="text-sm text-ink-soft max-w-2xl">
              The dedicated Habit Studio—with the Monday–Sunday check-in grid,
              90-day Asia/Kolkata consistency heatmap, and goal-linked habit
              cadences—arrives with the next milestone. Daily habit logging
              continues to work inside Command Center today.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <Button asChild size="sm">
            <Link href="/admin/jarvis">Open Center</Link>
          </Button>
          <Button asChild variant="ghost" size="sm">
            <Link href="/admin/goals">View Goals</Link>
          </Button>
        </div>
      </section>
    </div>
  );
}
