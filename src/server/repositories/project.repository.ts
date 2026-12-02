import type { Prisma } from "@prisma/client";

import { getPrisma } from "@/server/db/prisma";
import {
  computeProjectContentHash,
  computeProjectExternalKey,
} from "@/server/jarvis/content-integrity";

const prisma = () => getPrisma();

export async function listPublishedProjects() {
  return prisma().project.findMany({
    where: { isPublished: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

export async function listAllProjects() {
  return prisma().project.findMany({
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

export async function createProject(data: Prisma.ProjectCreateInput) {
  const techStack = Array.isArray(data.techStack) ? data.techStack : [];
  return prisma().project.create({
    data: {
      ...data,
      externalKey:
        data.externalKey ?? computeProjectExternalKey(data.title, data.slug),
      contentHash:
        data.contentHash ??
        computeProjectContentHash({
          title: data.title,
          summary: data.summary,
          techStack,
        }),
    },
  });
}

export async function updateProject(
  id: string,
  data: Prisma.ProjectUpdateInput,
) {
  const existing = await prisma().project.findUnique({ where: { id } });
  if (!existing) {
    return prisma().project.update({ where: { id }, data });
  }
  const nextTitle =
    typeof data.title === "string" ? data.title : existing.title;
  const nextSlug = typeof data.slug === "string" ? data.slug : existing.slug;
  const nextSummary =
    typeof data.summary === "string" ? data.summary : existing.summary;
  const nextStack = Array.isArray(data.techStack)
    ? data.techStack
    : existing.techStack;
  return prisma().project.update({
    where: { id },
    data: {
      ...data,
      externalKey:
        existing.externalKey ?? computeProjectExternalKey(nextTitle, nextSlug),
      contentHash: computeProjectContentHash({
        title: nextTitle,
        summary: nextSummary,
        techStack: nextStack,
      }),
    },
  });
}

export async function deleteProject(id: string) {
  return prisma().project.delete({ where: { id } });
}

export async function reorderProjects(orderedIds: string[]) {
  return prisma().$transaction(
    orderedIds.map((id, index) =>
      prisma().project.update({
        where: { id },
        data: { sortOrder: index },
      }),
    ),
  );
}
