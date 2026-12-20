import { unstable_cache } from "next/cache";
import { FALLBACK_PORTFOLIO } from "@/config/fallback-portfolio";
import { fetchFastApiJson, getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import type { PortfolioContent } from "@/types/portfolio";

type PortfolioSnapshot = PortfolioContent & { hasActiveResume?: boolean };

async function loadPublicPortfolio() {
  let data: PortfolioSnapshot | undefined;
  try {
    if (getFastApiBaseUrl()) {
      data = await fetchFastApiJson<PortfolioSnapshot>("/api/portfolio");
    }
  } catch (error) {
    console.warn("[portfolio] Failed to fetch from FastAPI:", error);
  }
  return {
    projects: data?.projects?.length
      ? data.projects
      : FALLBACK_PORTFOLIO.projects,
    experiences: data?.experiences?.length
      ? data.experiences
      : FALLBACK_PORTFOLIO.experiences,
    skillGroups: data?.skillGroups?.length
      ? data.skillGroups
      : FALLBACK_PORTFOLIO.skillGroups,
    marqueeRows: data?.marqueeRows?.length
      ? data.marqueeRows
      : FALLBACK_PORTFOLIO.marqueeRows,
    hasResume: Boolean(data?.hasActiveResume),
  };
}

// Resume visibility and published sections come from the same backend snapshot.
export const getPublicPortfolio = unstable_cache(
  loadPublicPortfolio,
  ["public-portfolio-v2"],
  {
    tags: ["projects", "skills", "experience", "resume"],
    revalidate: 300,
  },
);
