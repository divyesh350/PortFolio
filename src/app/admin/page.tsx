/**
 * @file page.tsx
 * @description Portfolio Command Deck Overview Dashboard with live CMS metrics
 *              and 1-click SSO redirect into JARVIS OS.
 */

"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  Briefcase,
  Cpu,
  FileText,
  FolderKanban,
  Globe,
  Sparkles,
} from "lucide-react";

import { PageHeader } from "@/components/admin/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StatStrip, type StatStripItem } from "@/components/ui/stat-strip";
import { resolveJarvisAppUrl } from "@/lib/host-urls";

interface OverviewCounts {
  projectsTotal: number;
  projectsPublished: number;
  experienceTotal: number;
  experienceCurrent: number;
  skillGroupsTotal: number;
  marqueeRowsTotal: number;
  resumeCount: number;
  activeResumeVersion: number | null;
}

export default function AdminDashboardPage() {
  const [counts, setCounts] = useState<OverviewCounts | null>(null);
  const [jarvisUrl, setJarvisUrl] = useState("/today");

  useEffect(() => {
    let active = true;
    (async () => {
      const resolvedJarvis = resolveJarvisAppUrl(
        window.location.host,
        "/today",
      );
      try {
        const [projRes, expRes, groupRes, marqueeRes, resumeRes] =
          await Promise.all([
            fetch("/api/admin/projects"),
            fetch("/api/admin/experience"),
            fetch("/api/admin/skills/groups"),
            fetch("/api/admin/skills/marquee"),
            fetch("/api/admin/resume"),
          ]);

        const projects = projRes.ok ? await projRes.json() : [];
        const experiences = expRes.ok ? await expRes.json() : [];
        const skillGroups = groupRes.ok ? await groupRes.json() : [];
        const marqueeRows = marqueeRes.ok ? await marqueeRes.json() : [];
        const resumeData = resumeRes.ok ? await resumeRes.json() : null;
        const versions = Array.isArray(resumeData?.versions)
          ? resumeData.versions
          : [];
        const activeResume = versions.find(
          (v: { isActive?: boolean; version?: number }) => v.isActive,
        );

        if (active) {
          setJarvisUrl(resolvedJarvis);
          setCounts({
            projectsTotal: Array.isArray(projects) ? projects.length : 0,
            projectsPublished: Array.isArray(projects)
              ? projects.filter((p: { isPublished?: boolean }) => p.isPublished)
                  .length
              : 0,
            experienceTotal: Array.isArray(experiences)
              ? experiences.length
              : 0,
            experienceCurrent: Array.isArray(experiences)
              ? experiences.filter((e: { isCurrent?: boolean }) => e.isCurrent)
                  .length
              : 0,
            skillGroupsTotal: Array.isArray(skillGroups)
              ? skillGroups.length
              : 0,
            marqueeRowsTotal: Array.isArray(marqueeRows)
              ? marqueeRows.length
              : 0,
            resumeCount: versions.length,
            activeResumeVersion: activeResume?.version ?? null,
          });
        }
      } catch {
        if (active) {
          setJarvisUrl(resolvedJarvis);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  const statItems: StatStripItem[] = [
    {
      id: "projects",
      label: "Projects",
      value: counts ? counts.projectsTotal : "—",
      sublabel: counts ? `${counts.projectsPublished} published` : "Loading…",
      href: "/admin/projects",
    },
    {
      id: "experience",
      label: "Experience",
      value: counts ? counts.experienceTotal : "—",
      sublabel: counts
        ? `${counts.experienceCurrent} current role`
        : "Loading…",
      href: "/admin/experience",
    },
    {
      id: "skills",
      label: "Skill Groups",
      value: counts ? counts.skillGroupsTotal : "—",
      sublabel: counts ? `${counts.marqueeRowsTotal} marquee rows` : "Loading…",
      href: "/admin/skills",
    },
    {
      id: "resume",
      label: "Resume Versions",
      value: counts ? counts.resumeCount : "—",
      sublabel: counts?.activeResumeVersion
        ? `v${counts.activeResumeVersion} active`
        : "No active PDF",
      tone: counts?.activeResumeVersion ? "ok" : "default",
      href: "/admin/resume",
    },
  ];

  const modules = [
    {
      href: "/admin/projects",
      title: "Projects",
      description:
        "Manage featured work cards, tech stacks, live URLs, and ordering.",
      icon: FolderKanban,
      meta: counts ? `${counts.projectsTotal} entries` : "CMS",
    },
    {
      href: "/admin/experience",
      title: "Experience",
      description:
        "Update career timeline roles, highlights, and current status.",
      icon: Briefcase,
      meta: counts ? `${counts.experienceTotal} entries` : "CMS",
    },
    {
      href: "/admin/skills",
      title: "Skills & Marquee",
      description:
        "Configure skill groups and horizontal velocity marquee rows.",
      icon: Cpu,
      meta: counts ? `${counts.skillGroupsTotal} groups` : "CMS",
    },
    {
      href: "/admin/resume",
      title: "Resume Auto-Sync",
      description:
        "Upload PDF versions, set active download, and sync parsed data.",
      icon: FileText,
      meta: counts?.activeResumeVersion
        ? `v${counts.activeResumeVersion}`
        : "PDF",
    },
  ] as const;

  const jarvisBase = jarvisUrl.replace(/\/(?:chat|today)$/, "");

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Portfolio · Command Deck"
        title="Overview"
        description="Manage your public portfolio CMS and launch JARVIS OS using your unified Google SSO session."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href="/" target="_blank" className="no-underline">
                <Globe className="size-3.5" aria-hidden="true" />
                <span>View Portfolio</span>
                <ArrowUpRight className="size-3.5" aria-hidden="true" />
              </Link>
            </Button>
            <Button variant="primary" asChild>
              <a href={jarvisUrl} className="no-underline">
                <Sparkles className="size-3.5" aria-hidden="true" />
                <span>Open JARVIS OS</span>
                <ArrowUpRight className="size-3.5" aria-hidden="true" />
              </a>
            </Button>
          </>
        }
      />

      <StatStrip items={statItems} />

      {/* JARVIS SSO Launcher Card */}
      <section className="rounded-xl border border-cd-line-strong bg-cd-surface p-5 sm:p-6">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-2">
            <div className="flex items-center gap-2.5">
              <Badge dot tone="ok">
                Unified Google SSO
              </Badge>
              <span className="font-mono text-2xs tracking-label text-cd-faint uppercase">
                Single Session
              </span>
            </div>
            <h2 className="font-serif-editorial text-2xl tracking-tight text-cd-text sm:text-3xl">
              JARVIS Personal AI Platform
            </h2>
            <p className="max-w-2xl text-compact text-cd-muted">
              Jump directly into JARVIS Chat, Life OS, Skills, Obsidian Vault,
              and Browser Automation without signing in again.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Button variant="primary" size="lg" asChild>
              <a href={jarvisUrl} className="no-underline">
                <Sparkles className="size-4" aria-hidden="true" />
                <span>Launch JARVIS</span>
                <ArrowUpRight className="size-4" aria-hidden="true" />
              </a>
            </Button>
            <Button variant="outline" asChild>
              <a href={`${jarvisBase}/life-os`} className="no-underline">
                <span>Life OS</span>
              </a>
            </Button>
            <Button variant="outline" asChild>
              <a href={`${jarvisBase}/skills`} className="no-underline">
                <span>Skills</span>
              </a>
            </Button>
            <Button variant="outline" asChild>
              <a href={`${jarvisBase}/obsidian`} className="no-underline">
                <span>Obsidian</span>
              </a>
            </Button>
          </div>
        </div>
      </section>

      {/* CMS Modules Grid */}
      <section className="space-y-3">
        <h2 className="font-mono text-2xs font-bold tracking-eyebrow text-cd-faint uppercase">
          Content Modules
        </h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {modules.map((mod) => {
            const Icon = mod.icon;
            return (
              <Link
                key={mod.href}
                href={mod.href}
                className="group flex flex-col justify-between rounded-xl border border-cd-line bg-cd-surface p-5 no-underline transition-colors hover:border-cd-line-strong hover:bg-cd-surface-2"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="flex size-9 items-center justify-center rounded-lg border border-cd-line bg-cd-bg text-cd-text">
                    <Icon className="size-4" aria-hidden="true" />
                  </div>
                  <span className="font-mono text-2xs tracking-label text-cd-faint uppercase">
                    {mod.meta}
                  </span>
                </div>
                <div className="mt-4 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-subhead font-semibold text-cd-text">
                      {mod.title}
                    </h3>
                    <ArrowRight
                      className="size-4 text-cd-muted transition-transform group-hover:translate-x-0.5 group-hover:text-cd-text"
                      aria-hidden="true"
                    />
                  </div>
                  <p className="text-compact text-cd-muted">
                    {mod.description}
                  </p>
                </div>
              </Link>
            );
          })}
        </div>
      </section>
    </div>
  );
}
