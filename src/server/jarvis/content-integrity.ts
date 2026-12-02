/**
 * @file content-integrity.ts
 * @description Shared deterministic hashing, external-key normalization, fuzzy duplicate
 *              detection, and transactional merge helpers for Portfolio CMS (`Project`,
 *              `Experience`) and Life OS entities (`JarvisTask`, `LifeGoal`).
 *
 * @responsibilities
 * - Compute stable `externalKey`, `contentHash`, and `highlightsHash` values for resume diffing.
 * - Detect near-duplicate Projects/Experiences via normalized title token overlap and tech-stack overlap.
 * - Detect near-duplicate open tasks, projects, and goals (F10 duplicate prevention).
 * - Merge two duplicate `Project` or `Experience` records atomically in one Prisma transaction.
 *
 * @dependencies
 * - node:crypto: createHash
 * - src/lib/slugify: slugify
 * - src/server/db/prisma: getPrisma
 * - src/server/cache/refresh-portfolio: refreshPortfolioFromRoute
 *
 * @usedBy
 * - src/server/jarvis/resume/resume-service.ts
 * - src/app/api/admin/content/merge/route.ts
 * - src/server/jarvis/tool-orchestrator.ts
 * - scripts/backfill-v9-phase0.ts
 *
 * @author Divyesh
 * @created 2026-12-02
 */

import { createHash } from "node:crypto";
import { slugify } from "@/lib/slugify";
import { refreshPortfolioFromRoute } from "@/server/cache/refresh-portfolio";
import { getPrisma } from "@/server/db/prisma";

const DUPLICATE_STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "for",
  "to",
  "of",
  "in",
  "on",
  "with",
  "platform",
  "app",
  "system",
  "web",
  "portal",
  "service",
]);

export function normalizeIntegrityText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenizeMeaningful(value: string): string[] {
  const norm = normalizeIntegrityText(value);
  if (!norm) return [];
  const rawTokens = norm.split(" ").filter(Boolean);
  const filtered = rawTokens.filter(
    (t) => t.length >= 2 && !DUPLICATE_STOP_WORDS.has(t),
  );
  return Array.from(new Set(filtered.length > 0 ? filtered : rawTokens));
}

function jaccardSimilarity(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  const union = new Set([...setA, ...setB]).size;
  return union > 0 ? intersection / union : 0;
}

function overlapRatioMin(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  return intersection / Math.min(setA.size, setB.size);
}

export function computeProjectExternalKey(
  title: string,
  slug?: string | null,
): string {
  const cleanSlug = slug?.trim() || slugify(title);
  return `proj:${cleanSlug || normalizeIntegrityText(title).replace(/\s+/g, "-")}`;
}

export function computeExperienceExternalKey(
  company: string,
  role: string,
  period?: string | null,
): string {
  const c = slugify(company) || "company";
  const r = slugify(role) || "role";
  const p = period ? `-${slugify(period)}` : "";
  return `exp:${c}--${r}${p}`.slice(0, 120);
}

export function computeProjectContentHash(input: {
  title: string;
  summary: string;
  techStack: string[];
}): string {
  const payload = JSON.stringify({
    title: normalizeIntegrityText(input.title),
    summary: normalizeIntegrityText(input.summary),
    techStack: input.techStack.map((t) => normalizeIntegrityText(t)).sort(),
  });
  return createHash("sha256").update(payload).digest("hex").slice(0, 24);
}

/**
 * Hashes normalized ordered highlights preserving exact bullet count so any added/removed/edited
 * bullet triggers an update in Resume sync.
 */
export function computeExperienceHighlightsHash(highlights: string[]): string {
  const normalized = highlights
    .map((h) => normalizeIntegrityText(h))
    .filter(Boolean);
  const payload = JSON.stringify({
    count: normalized.length,
    bullets: normalized,
  });
  return createHash("sha256").update(payload).digest("hex").slice(0, 24);
}

export interface ProjectSimilarityCandidate {
  id: string;
  slug: string;
  externalKey?: string | null;
  title: string;
  techStack: string[];
}

export interface ProjectDuplicateMatch<
  T extends ProjectSimilarityCandidate = ProjectSimilarityCandidate,
> {
  candidate: T;
  score: number;
  reason: string;
}

/**
 * Scores a candidate project against existing projects using normalized title tokens
 * (`Mezudion AI API` vs `Mezudion AI Gateway`) and tech-stack overlap (`FieldCRM` vs `Mezudion CRM`).
 */
export function scoreProjectSimilarity(
  a: { title: string; techStack?: string[] },
  b: { title: string; techStack?: string[] },
): { score: number; reason: string } {
  const titleA = normalizeIntegrityText(a.title);
  const titleB = normalizeIntegrityText(b.title);
  if (titleA && titleA === titleB) {
    return { score: 1, reason: "Exact normalized title match" };
  }

  const tokensA = tokenizeMeaningful(a.title);
  const tokensB = tokenizeMeaningful(b.title);
  const titleJaccard = jaccardSimilarity(tokensA, tokensB);
  const titleMinOverlap = overlapRatioMin(tokensA, tokensB);

  const stackA = (a.techStack ?? [])
    .map((s) => normalizeIntegrityText(s))
    .filter(Boolean);
  const stackB = (b.techStack ?? [])
    .map((s) => normalizeIntegrityText(s))
    .filter(Boolean);
  const stackJaccard = jaccardSimilarity(stackA, stackB);
  const stackSharedCount = stackA.filter((s) => stackB.includes(s)).length;

  // Catch branded renames sharing a core domain suffix like "FieldCRM" vs "Mezudion CRM"
  const compactA = titleA.replace(/\s+/g, "");
  const compactB = titleB.replace(/\s+/g, "");
  const sharedCrmOrSuffix =
    (compactA.endsWith("crm") && compactB.endsWith("crm")) ||
    (compactA.includes("crm") && compactB.includes("crm"));

  let score = titleJaccard * 0.65 + stackJaccard * 0.35;
  const reasons: string[] = [];

  if (titleMinOverlap >= 0.66) {
    score = Math.max(score, 0.72);
    reasons.push("title token overlap");
  } else if (titleJaccard >= 0.5) {
    reasons.push("similar title tokens");
  }

  if (stackSharedCount >= 2 || stackJaccard >= 0.4) {
    score = Math.max(score, titleMinOverlap >= 0.5 ? 0.76 : score + 0.18);
    reasons.push(`${stackSharedCount} shared stack items`);
  }

  if (sharedCrmOrSuffix) {
    score = Math.max(score, 0.68);
    reasons.push("matching product category (CRM)");
  }

  return {
    score: Math.min(1, Math.round(score * 100) / 100),
    reason: reasons.join(" + ") || "low similarity",
  };
}

export function findPossibleProjectMatches<
  T extends ProjectSimilarityCandidate,
>(
  target: { id?: string; title: string; techStack?: string[] },
  existing: T[],
  threshold = 0.55,
): ProjectDuplicateMatch<T>[] {
  const matches: ProjectDuplicateMatch<T>[] = [];
  for (const item of existing) {
    if (target.id && item.id === target.id) continue;
    const { score, reason } = scoreProjectSimilarity(target, item);
    if (score >= threshold) {
      matches.push({ candidate: item, score, reason });
    }
  }
  return matches.sort((a, b) => b.score - a.score);
}

export function findDuplicatePairsInProjects<
  T extends ProjectSimilarityCandidate,
>(
  projects: T[],
  threshold = 0.55,
): Array<{ a: T; b: T; score: number; reason: string }> {
  const pairs: Array<{ a: T; b: T; score: number; reason: string }> = [];
  for (let i = 0; i < projects.length; i++) {
    for (let j = i + 1; j < projects.length; j++) {
      const a = projects[i]!;
      const b = projects[j]!;
      const { score, reason } = scoreProjectSimilarity(a, b);
      if (score >= threshold) {
        pairs.push({ a, b, score, reason });
      }
    }
  }
  return pairs.sort((x, y) => y.score - x.score);
}

export interface DuplicateEntityCandidate {
  id: string;
  title: string;
  status?: string | null;
}

/**
 * Checks whether a candidate task, workspace project, or life goal matches an existing open record (F10).
 */
export function findNearDuplicateEntity<T extends DuplicateEntityCandidate>(
  candidateTitle: string,
  existing: T[],
  threshold = 0.62,
): { match: T; score: number } | null {
  const normCandidate = normalizeIntegrityText(candidateTitle);
  const candidateTokens = tokenizeMeaningful(candidateTitle);
  if (!normCandidate) return null;

  let best: { match: T; score: number } | null = null;
  for (const row of existing) {
    const normRow = normalizeIntegrityText(row.title);
    if (!normRow) continue;
    if (normRow === normCandidate) {
      return { match: row, score: 1 };
    }
    const rowTokens = tokenizeMeaningful(row.title);
    const jacc = jaccardSimilarity(candidateTokens, rowTokens);
    const minOv = overlapRatioMin(candidateTokens, rowTokens);
    const score = Math.max(
      jacc,
      minOv >= 0.8 && Math.min(candidateTokens.length, rowTokens.length) >= 2
        ? 0.78
        : 0,
    );
    if (score >= threshold && (!best || score > best.score)) {
      best = { match: row, score };
    }
  }
  return best;
}

/**
 * Transactionally merges `sourceId` into `targetId` for `project` or `experience`,
 * keeping non-empty URLs/summaries/longer highlights and deleting the redundant row.
 */
export async function mergeDuplicateContentRecords(
  input: {
    entityType: "project" | "experience";
    keepId: string;
    removeId: string;
  },
  prismaOverride?: ReturnType<typeof getPrisma>,
): Promise<{ ok: true; keptId: string; removedId: string }> {
  if (input.keepId === input.removeId) {
    throw new Error("Cannot merge a record with itself.");
  }

  const prisma = prismaOverride ?? getPrisma();

  if (input.entityType === "project") {
    await prisma.$transaction(async (tx) => {
      const [keep, remove] = await Promise.all([
        tx.project.findUnique({ where: { id: input.keepId } }),
        tx.project.findUnique({ where: { id: input.removeId } }),
      ]);
      if (!keep || !remove) {
        throw new Error("Both project records must exist to merge.");
      }

      const mergedTechStack = Array.from(
        new Set([...keep.techStack, ...remove.techStack]),
      );
      const mergedSummary =
        keep.summary.length >= remove.summary.length
          ? keep.summary
          : remove.summary;

      await tx.project.update({
        where: { id: keep.id },
        data: {
          summary: mergedSummary,
          techStack: mergedTechStack,
          liveUrl: keep.liveUrl ?? remove.liveUrl,
          repoUrl: keep.repoUrl ?? remove.repoUrl,
          isFeatured: keep.isFeatured || remove.isFeatured,
          isPublished: keep.isPublished || remove.isPublished,
          externalKey:
            keep.externalKey ??
            computeProjectExternalKey(keep.title, keep.slug),
          contentHash: computeProjectContentHash({
            title: keep.title,
            summary: mergedSummary,
            techStack: mergedTechStack,
          }),
        },
      });
      await tx.project.delete({ where: { id: remove.id } });
    });
  } else {
    await prisma.$transaction(async (tx) => {
      const [keep, remove] = await Promise.all([
        tx.experience.findUnique({ where: { id: input.keepId } }),
        tx.experience.findUnique({ where: { id: input.removeId } }),
      ]);
      if (!keep || !remove) {
        throw new Error("Both experience records must exist to merge.");
      }

      const mergedHighlights =
        keep.highlights.length >= remove.highlights.length
          ? keep.highlights
          : remove.highlights;
      const mergedTechStack = Array.from(
        new Set([...keep.techStack, ...remove.techStack]),
      );

      await tx.experience.update({
        where: { id: keep.id },
        data: {
          companyUrl: keep.companyUrl ?? remove.companyUrl,
          summary:
            (keep.summary?.length ?? 0) >= (remove.summary?.length ?? 0)
              ? keep.summary
              : remove.summary,
          highlights: mergedHighlights,
          techStack: mergedTechStack,
          isCurrent: keep.isCurrent || remove.isCurrent,
          isPublished: keep.isPublished || remove.isPublished,
          externalKey:
            keep.externalKey ??
            computeExperienceExternalKey(keep.company, keep.role, keep.period),
          highlightsHash: computeExperienceHighlightsHash(mergedHighlights),
        },
      });
      await tx.experience.delete({ where: { id: remove.id } });
    });
  }

  if (!prismaOverride) {
    try {
      refreshPortfolioFromRoute();
    } catch {
      // Ignore outside Next.js request context
    }
  }

  return { ok: true, keptId: input.keepId, removedId: input.removeId };
}
