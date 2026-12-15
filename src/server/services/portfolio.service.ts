import { unstable_cache } from "next/cache";

import type { PortfolioContent, SkillMarqueeToken } from "@/types/portfolio";
import { fetchFastApiJson, getFastApiBaseUrl } from "@/lib/fastapi-bridge";

function _parseMarqueeItems(value: unknown): SkillMarqueeToken[] {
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

    // If no FastAPI URL, return empty (will use fallback in page)
    return empty;
  } catch (error) {
    console.warn("[portfolio] Failed to fetch from FastAPI:", error);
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
    return false;
  } catch {
    return false;
  }
}

export const hasActiveResumePublished = unstable_cache(
  fetchHasActiveResume,
  ["active-resume-meta"],
  { tags: ["resume"], revalidate: 300 },
);
