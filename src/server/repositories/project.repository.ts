import type { Prisma } from "@prisma/client";

import { getPrisma } from "@/server/db/prisma";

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
  return prisma().project.create({ data });
}

export async function updateProject(
  id: string,
  data: Prisma.ProjectUpdateInput,
) {
  return prisma().project.update({ where: { id }, data });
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
