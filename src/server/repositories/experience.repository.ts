import type { Prisma } from "@prisma/client";

import { getPrisma } from "@/server/db/prisma";
import {
  computeExperienceExternalKey,
  computeExperienceHighlightsHash,
} from "@/server/jarvis/content-integrity";

const prisma = () => getPrisma();

export async function listPublishedExperiences() {
  return prisma().experience.findMany({
    where: { isPublished: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

export async function listAllExperiences() {
  return prisma().experience.findMany({
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

export async function createExperience(data: Prisma.ExperienceCreateInput) {
  const highlights = Array.isArray(data.highlights) ? data.highlights : [];
  return prisma().experience.create({
    data: {
      ...data,
      externalKey:
        data.externalKey ??
        computeExperienceExternalKey(data.company, data.role, data.period),
      highlightsHash:
        data.highlightsHash ?? computeExperienceHighlightsHash(highlights),
    },
  });
}

export async function updateExperience(
  id: string,
  data: Prisma.ExperienceUpdateInput,
) {
  const existing = await prisma().experience.findUnique({ where: { id } });
  if (!existing) {
    return prisma().experience.update({ where: { id }, data });
  }
  const nextCompany =
    typeof data.company === "string" ? data.company : existing.company;
  const nextRole = typeof data.role === "string" ? data.role : existing.role;
  const nextPeriod =
    typeof data.period === "string" ? data.period : existing.period;
  const nextHighlights = Array.isArray(data.highlights)
    ? data.highlights
    : existing.highlights;
  return prisma().experience.update({
    where: { id },
    data: {
      ...data,
      externalKey:
        existing.externalKey ??
        computeExperienceExternalKey(nextCompany, nextRole, nextPeriod),
      highlightsHash: computeExperienceHighlightsHash(nextHighlights),
    },
  });
}

export async function deleteExperience(id: string) {
  return prisma().experience.delete({ where: { id } });
}

export async function reorderExperiences(orderedIds: string[]) {
  return prisma().$transaction(
    orderedIds.map((id, index) =>
      prisma().experience.update({
        where: { id },
        data: { sortOrder: index },
      }),
    ),
  );
}
