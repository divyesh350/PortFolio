/**
 * @file page.tsx
 * @description Public `/u/[username]` shareable portfolio profile.
 */

import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PERSONAL_INFO } from "@/config/personal-info";
import { FALLBACK_PORTFOLIO } from "@/config/fallback-portfolio";
import {
  getPortfolioContent,
  hasActiveResumePublished,
} from "@/server/services/portfolio.service";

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

  // For single-user, only allow the main username
  if (slug !== "divyesh") {
    notFound();
  }

  const [content, hasResume] = await Promise.all([
    getPortfolioContent(),
    hasActiveResumePublished(),
  ]);

  const projects =
    content.projects.length > 0
      ? content.projects
      : FALLBACK_PORTFOLIO.projects;
  const experiences =
    content.experiences.length > 0
      ? content.experiences
      : FALLBACK_PORTFOLIO.experiences;

  return (
    <main className="min-h-screen bg-gray-950 px-6 py-16 text-gray-100">
      <div className="mx-auto max-w-3xl space-y-8">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-gray-800 pb-6">
          <div>
            <p className="font-sans text-xs tracking-widest text-gray-500 uppercase">
              /u/{slug} · Portfolio
            </p>
            <h1 className="mt-1 font-display text-4xl tracking-tight text-white">
              {PERSONAL_INFO.identity.fullName}
            </h1>
            <p className="mt-1 font-sans text-sm text-gray-400">
              {PERSONAL_INFO.hero.tagline}
            </p>
          </div>
          <Link
            href="/"
            className="rounded-full border border-gray-700 bg-gray-900 px-4 py-1.5 font-sans text-xs font-medium text-gray-400 no-underline transition hover:border-white hover:text-white"
          >
            View Full Portfolio
          </Link>
        </header>

        <section className="rounded-xl border border-gray-800 bg-gray-900 p-6">
          <h2 className="font-sans text-sm font-semibold text-white">
            About {PERSONAL_INFO.identity.firstName}
          </h2>
          <p className="mt-1 font-sans text-xs text-gray-400">
            Full-stack engineer building production platforms and AI systems.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            {hasResume && (
              <a
                href="/api/resume"
                download="Divyesh-Bakaraniya-Resume.pdf"
                className="rounded-md bg-red-600 px-4 py-2 font-sans text-xs font-semibold text-white no-underline"
              >
                Download Resume PDF ↓
              </a>
            )}
            <Link
              href="/"
              className="rounded-md border border-gray-700 px-4 py-2 font-sans text-xs font-medium text-gray-400 no-underline hover:text-white"
            >
              View Full Portfolio
            </Link>
          </div>
        </section>

        {/* Quick Stats */}
        <section className="rounded-xl border border-gray-800 bg-gray-900 p-6">
          <h3 className="mb-4 font-sans text-sm font-semibold text-white">
            Highlights
          </h3>
          <div className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <p className="text-gray-500">Projects</p>
              <p className="font-bold text-white">{projects.length}</p>
            </div>
            <div>
              <p className="text-gray-500">Experience</p>
              <p className="font-bold text-white">{experiences.length}</p>
            </div>
            <div>
              <p className="text-gray-500">Skills</p>
              <p className="font-bold text-white">
                {PERSONAL_INFO.sections.skillsHeading}
              </p>
            </div>
            <div>
              <p className="text-gray-500">Location</p>
              <p className="font-bold text-white">
                {PERSONAL_INFO.hero.locationCity}
              </p>
            </div>
          </div>
        </section>

        {/* Contact */}
        <section className="rounded-xl border border-gray-800 bg-gray-900 p-6">
          <h3 className="mb-4 font-sans text-sm font-semibold text-white">
            Get in Touch
          </h3>
          <div className="space-y-2 text-sm">
            <a
              href={`mailto:${PERSONAL_INFO.contact.email}`}
              className="flex items-center gap-2 text-gray-400 no-underline hover:text-white"
            >
              <svg
                className="size-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
                />
              </svg>
              {PERSONAL_INFO.contact.email}
            </a>
            {PERSONAL_INFO.contact.socialLinks.map((link, i) => (
              <a
                key={i}
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 text-gray-400 no-underline hover:text-white"
              >
                {link.label}
              </a>
            ))}
          </div>
        </section>
      </div>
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
        <main className="min-h-screen bg-gray-950 px-6 py-16 text-gray-100">
          <div className="mx-auto max-w-3xl text-xs text-gray-500">
            Loading profile…
          </div>
        </main>
      }
    >
      <PublicUserProfileContent params={params} />
    </Suspense>
  );
}
