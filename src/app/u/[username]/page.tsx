/**
 * @file page.tsx
 * @description Public `/u/[username]` shareable portfolio & grounded Recruiter AI page
 *              with subtle "Powered by JARVIS OS" viral growth badge.
 */

import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PERSONAL_INFO } from "@/config/personal-info";
import { RecruiterAiWidget } from "@/components/portfolio/recruiter-ai-widget";
import { getPrisma } from "@/server/db/prisma";

const RESERVED_SLUGS = new Set([
  "admin",
  "api",
  "login",
  "onboarding",
  "pricing",
  "billing",
  "u",
  "auth",
  "static",
  "public",
  "health",
  "ws",
]);

async function PublicUserProfileContent({
  params,
}: {
  params: Promise<{ username: string }>;
}) {
  const { username } = await params;
  const slug = username.trim().toLowerCase();
  if (!slug || RESERVED_SLUGS.has(slug)) {
    notFound();
  }

  let displayName = PERSONAL_INFO.identity.fullName;
  let hasResume = false;
  let planTier = "ultra";

  try {
    const prisma = getPrisma();
    const tenant = await prisma.tenant.findUnique({ where: { slug } });
    if (!tenant && slug !== "default" && slug !== "divyesh") {
      if (process.env.SAAS_MODE === "true") {
        notFound();
      }
    }
    if (tenant) {
      planTier = tenant.planTier;
      const user = await prisma.user.findFirst({
        where: { tenantId: tenant.id },
        select: { name: true },
      });
      if (user?.name) displayName = user.name;
      const resume = await prisma.resumeDocument.findFirst({
        where: { tenantId: tenant.id, isActive: true },
        select: { id: true },
      });
      hasResume = Boolean(resume);
    }
  } catch {
    // Graceful static fallback when DB is unavailable in build/preview
  }

  return (
    <main className="min-h-screen bg-bg px-6 py-16 text-ink">
      <div className="mx-auto max-w-3xl space-y-8">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-line pb-6">
          <div>
            <p className="font-sans text-xs tracking-widest text-mute uppercase">
              /u/{slug} · {planTier.toUpperCase()}
            </p>
            <h1 className="mt-1 font-display text-4xl tracking-tight text-ink">
              {displayName}
            </h1>
            <p className="mt-1 font-sans text-sm text-ink-soft">
              {PERSONAL_INFO.hero.tagline}
            </p>
          </div>
          <Link
            href="/admin/login"
            className="bg-bg-elev rounded-full border border-line px-4 py-1.5 font-sans text-xs font-medium text-ink-soft no-underline transition hover:border-ink hover:text-ink"
          >
            Powered by JARVIS OS ↗
          </Link>
        </header>

        <section className="bg-bg-elev rounded-xl border border-line p-6">
          <h2 className="font-sans text-sm font-semibold text-ink">
            Public Recruiter AI Assistant
          </h2>
          <p className="mt-1 font-sans text-xs text-ink-soft">
            Ask about shipped architecture, stack depth, experience, or role
            availability. Responses are strictly grounded in{" "}
            <code className="text-ink">isPublic = true</code> portfolio records.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            {hasResume && (
              <a
                href="/api/resume"
                download="Divyesh-Bakaraniya-Resume.pdf"
                className="rounded-md bg-red px-4 py-2 font-sans text-xs font-semibold text-ink no-underline"
              >
                Download Resume PDF ↓
              </a>
            )}
            <Link
              href="/"
              className="rounded-md border border-line px-4 py-2 font-sans text-xs font-medium text-ink-soft no-underline hover:text-ink"
            >
              View Full 3D Portfolio
            </Link>
          </div>
        </section>
      </div>

      <RecruiterAiWidget
        hasResume={hasResume}
        defaultOpen
        showPoweredByBadge
        tenantSlug={slug}
      />
    </main>
  );
}

export default function PublicUserProfilePage({
  params,
}: {
  params: Promise<{ username: string }>;
}) {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen bg-bg px-6 py-16 text-ink">
          <div className="mx-auto max-w-3xl text-xs text-mute">
            Loading profile…
          </div>
        </main>
      }
    >
      <PublicUserProfileContent params={params} />
    </Suspense>
  );
}
