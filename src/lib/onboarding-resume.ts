/**
 * @file onboarding-resume.ts
 * @description Normalizes parsed resume JSON from either Next.js (`resumeExtractSchema`)
 *              or FastAPI (`parse_resume_pdf_with_gemini`) into the UI preview shape
 *              consumed by `OnboardingWizard`.
 *
 * @responsibilities
 * - Flatten FastAPI `{ category, items[] }` skill groups into `{ name, category }[]`.
 * - Map FastAPI `experiences` (`period`, `isCurrent`) into `{ company, role, startDate, endDate }[]`.
 * - Map FastAPI `projects` (`summary`) into `{ title, tagline, techStack }[]`.
 *
 * @usedBy
 * - src/components/admin/OnboardingWizard.tsx
 * - src/app/admin/onboarding/page.tsx
 *
 * @author Divyesh
 * @created 2026-12-08
 */

export interface OnboardingResumeExtract {
  summary: string;
  skills: Array<{ name: string; category: string }>;
  experience: Array<{
    company: string;
    role: string;
    startDate: string;
    endDate: string;
  }>;
  projects: Array<{
    title: string;
    tagline: string;
    techStack: string[];
  }>;
}

function splitPeriod(
  period: unknown,
  isCurrent: unknown,
): { startDate: string; endDate: string } {
  const raw = typeof period === "string" ? period.trim() : "";
  if (!raw) {
    return { startDate: "", endDate: isCurrent ? "Present" : "" };
  }
  const parts = raw.split(/\s*(?:–|—|-|\bto\b)\s*/i).filter(Boolean);
  if (parts.length >= 2) {
    return {
      startDate: parts[0] ?? "",
      endDate: parts.slice(1).join(" - "),
    };
  }
  return {
    startDate: raw,
    endDate: isCurrent ? "Present" : "",
  };
}

/**
 * Normalizes a `ResumeDocument.parsedJson` payload from either backend into
 * a safe, non-null `OnboardingResumeExtract` object.
 */
export function normalizeOnboardingResumeExtract(
  raw: unknown,
  fallbackSummary = "",
): OnboardingResumeExtract {
  const record =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const summary =
    typeof record.summary === "string" && record.summary.trim()
      ? record.summary.trim()
      : fallbackSummary;

  const rawSkills = Array.isArray(record.skills) ? record.skills : [];
  const skills: OnboardingResumeExtract["skills"] = [];
  for (const entry of rawSkills) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.name === "string" && item.name.trim()) {
      skills.push({
        name: item.name.trim(),
        category:
          typeof item.category === "string" && item.category.trim()
            ? item.category.trim()
            : "Core",
      });
    } else if (Array.isArray(item.items)) {
      const category =
        typeof item.category === "string" && item.category.trim()
          ? item.category.trim()
          : "Core";
      for (const skillName of item.items) {
        if (typeof skillName === "string" && skillName.trim()) {
          skills.push({ name: skillName.trim(), category });
        }
      }
    }
  }

  const rawExp = Array.isArray(record.experience)
    ? record.experience
    : Array.isArray(record.experiences)
      ? record.experiences
      : [];
  const experience: OnboardingResumeExtract["experience"] = [];
  for (const entry of rawExp) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const company = typeof item.company === "string" ? item.company.trim() : "";
    const role = typeof item.role === "string" ? item.role.trim() : "";
    if (!company && !role) continue;
    const hasDates =
      typeof item.startDate === "string" || typeof item.endDate === "string";
    const { startDate, endDate } = hasDates
      ? {
          startDate:
            typeof item.startDate === "string" ? item.startDate.trim() : "",
          endDate: typeof item.endDate === "string" ? item.endDate.trim() : "",
        }
      : splitPeriod(item.period, item.isCurrent);
    experience.push({ company, role, startDate, endDate });
  }

  const rawProjects = Array.isArray(record.projects) ? record.projects : [];
  const projects: OnboardingResumeExtract["projects"] = [];
  for (const entry of rawProjects) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const title = typeof item.title === "string" ? item.title.trim() : "";
    if (!title) continue;
    const tagline =
      typeof item.tagline === "string" && item.tagline.trim()
        ? item.tagline.trim()
        : typeof item.summary === "string"
          ? item.summary.trim()
          : "";
    const techStack = Array.isArray(item.techStack)
      ? item.techStack.filter(
          (t): t is string => typeof t === "string" && t.trim().length > 0,
        )
      : [];
    projects.push({ title, tagline, techStack });
  }

  return { summary, skills, experience, projects };
}
