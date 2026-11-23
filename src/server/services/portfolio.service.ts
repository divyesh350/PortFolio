import { unstable_cache } from "next/cache";

import type {
  PortfolioContent,
  SkillMarqueeToken,
} from "@/types/portfolio";
import { listPublishedProjects } from "@/server/repositories/project.repository";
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
  try {
    const [projects, skillGroups, marqueeRows] = await Promise.all([
      listPublishedProjects(),
      listPublishedSkillGroups(),
      listPublishedMarqueeRows(),
    ]);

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
    console.error("Failed to load portfolio content", error);
    return { projects: [], skillGroups: [], marqueeRows: [] };
  }
}

export const getPortfolioContent = unstable_cache(
  fetchPortfolioContent,
  ["portfolio-content"],
  { tags: ["projects", "skills"], revalidate: 300 },
);