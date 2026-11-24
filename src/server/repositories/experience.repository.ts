import type { Prisma } from "@prisma/client";

import { getPrisma } from "@/server/db/prisma";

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
  return prisma().experience.create({ data });
}

export async function updateExperience(
  id: string,
  data: Prisma.ExperienceUpdateInput,
) {
  return prisma().experience.update({ where: { id }, data });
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
