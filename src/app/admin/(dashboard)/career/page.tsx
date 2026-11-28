/**
 * @file page.tsx
 * @description Placeholder shell page for /admin/career so the LIFE OS rail link never 404s
 *              ahead of the Milestone 3 Career & Auto-Apply Hub split.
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
 * - Next.js App Router (/admin/career)
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import Link from "next/link";
import { Briefcase } from "lucide-react";
import { PageHeader } from "@/components/admin/page-header";
import { Button } from "@/components/ui/button";
import { requireAdminSession } from "@/server/auth/session";

export const metadata = {
  title: "Career | JARVIS Life OS",
};

export default async function AdminCareerPage() {
  await requireAdminSession();

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="LIFE OS"
        title="Career"
        description="Job Scout pipeline, MacBook auto-apply runner, prep kits, and interview logs."
      />

      <section className="rounded-xl border border-line bg-surface/80 p-6 space-y-4">
        <div className="flex items-start gap-3">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-arc/30 bg-arc/10 text-arc">
            <Briefcase className="size-4" aria-hidden="true" />
          </span>
          <div className="space-y-1.5">
            <h2 className="font-display text-xl font-bold uppercase tracking-tight text-ink">
              Career Hub Arrives in Milestone 3
            </h2>
            <p className="text-sm text-ink-soft max-w-2xl">
              The dedicated Career Studio—splitting Job Scout, MacBook runner
              approvals, proof screenshots, and tailored Prep Kits out of
              Finance—arrives with the next milestone. Your active job pipeline
              remains accessible in Finance right now.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <Button asChild size="sm">
            <Link href="/admin/finance">Open Finance &amp; Pipeline</Link>
          </Button>
          <Button asChild variant="ghost" size="sm">
            <Link href="/admin/workspace">Open Workspace</Link>
          </Button>
        </div>
      </section>
    </div>
  );
}
