import { unstable_cache } from "next/cache";

import type { PortfolioContent, SkillMarqueeToken } from "@/types/portfolio";
import { fetchFastApiJson, getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import { getPrisma } from "@/server/db/prisma";
import {
  formatDatabaseUnavailableReason,
  isDatabaseReachable,
} from "@/server/db/check-database";
import { listPublishedProjects } from "@/server/repositories/project.repository";
import { listPublishedExperiences } from "@/server/repositories/experience.repository";
import {
  listPublishedMarqueeRows,
  listPublishedSkillGroups,
} from "@/server/repositories/skill.repository";

function parseMarqueeItems(value: unknown): SkillMarqueeToken[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((item) => {
      if (!item || typeof item !== "object") {
        return false;
      }

      const record = item as Record<string, unknown>;
      return (
        typeof record.label === "string" && typeof record.outlined === "boolean"
      );
    })
    .map((item) => {
      const record = item as { label: string; outlined: boolean };
      return { label: record.label, outlined: record.outlined };
    });
}

async function fetchPortfolioContent(): Promise<PortfolioContent> {
  const empty: PortfolioContent = {
    projects: [],
    experiences: [],
    skillGroups: [],
    marqueeRows: [],
  };

  try {
    if (getFastApiBaseUrl()) {
      return await fetchFastApiJson<PortfolioContent>("/api/portfolio");
    }

    const reachable = await isDatabaseReachable();
    if (!reachable) {
      console.warn(
        "[portfolio] %s Using FALLBACK_PORTFOLIO for this build/request.",
        formatDatabaseUnavailableReason({ code: "P1001" }),
      );
      return empty;
    }

    const [projects, experiences, skillGroups, marqueeRows] = await Promise.all(
      [
        listPublishedProjects(),
        listPublishedExperiences(),
        listPublishedSkillGroups(),
        listPublishedMarqueeRows(),
      ],
    );

    return {
      projects: projects.map((project) => ({
        id: project.id,
        slug: project.slug,
        title: project.title,
        summary: project.summary,
        techStack: project.techStack,
        liveUrl: project.liveUrl,
        repoUrl: project.repoUrl,
        isFeatured: project.isFeatured,
        isPublished: project.isPublished,
        sortOrder: project.sortOrder,
      })),
      experiences: experiences.map((entry) => ({
        id: entry.id,
        role: entry.role,
        company: entry.company,
        companyUrl: entry.companyUrl,
        location: entry.location,
        employmentType: entry.employmentType,
        period: entry.period,
        isCurrent: entry.isCurrent,
        summary: entry.summary,
        highlights: entry.highlights,
        techStack: entry.techStack,
        isPublished: entry.isPublished,
        sortOrder: entry.sortOrder,
      })),
      skillGroups: skillGroups.map((group) => ({
        id: group.id,
        title: group.title,
        items: group.items,
        isPublished: group.isPublished,
        sortOrder: group.sortOrder,
      })),
      marqueeRows: marqueeRows.map((row) => ({
        id: row.id,
        direction: row.direction === "right" ? "right" : "left",
        shiftPercent: row.shiftPercent,
        items: parseMarqueeItems(row.items),
        isPublished: row.isPublished,
        sortOrder: row.sortOrder,
      })),
    };
  } catch (error) {
    console.warn("[portfolio] %s", formatDatabaseUnavailableReason(error));
    return empty;
  }
}

export const getPortfolioContent = unstable_cache(
  fetchPortfolioContent,
  ["portfolio-content"],
  { tags: ["projects", "skills", "experience"], revalidate: 300 },
);

async function fetchHasActiveResume(): Promise<boolean> {
  try {
    if (getFastApiBaseUrl()) {
      const payload = await fetchFastApiJson<{ hasActiveResume?: boolean }>(
        "/api/portfolio",
      );
      return Boolean(payload.hasActiveResume);
    }

    const reachable = await isDatabaseReachable();
    if (!reachable) return false;
    const active = await getPrisma().resumeDocument.findFirst({
      where: { isActive: true },
      select: { id: true },
    });
    return Boolean(active);
  } catch {
    return false;
  }
}

export const hasActiveResumePublished = unstable_cache(
  fetchHasActiveResume,
  ["active-resume-meta"],
  { tags: ["resume"], revalidate: 300 },
);
