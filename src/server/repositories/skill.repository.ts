import type { Prisma } from "@prisma/client";

import { getPrisma } from "@/server/db/prisma";

const prisma = () => getPrisma();

export async function listPublishedSkillGroups() {
  return prisma().skillGroup.findMany({
    where: { isPublished: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

export async function listPublishedMarqueeRows() {
  return prisma().skillMarqueeRow.findMany({
    where: { isPublished: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

export async function listAllSkillGroups() {
  return prisma().skillGroup.findMany({
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

export async function listAllMarqueeRows() {
  return prisma().skillMarqueeRow.findMany({
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

export async function createSkillGroup(data: Prisma.SkillGroupCreateInput) {
  return prisma().skillGroup.create({ data });
}

export async function updateSkillGroup(
  id: string,
  data: Prisma.SkillGroupUpdateInput,
) {
  return prisma().skillGroup.update({ where: { id }, data });
}

export async function deleteSkillGroup(id: string) {
  return prisma().skillGroup.delete({ where: { id } });
}

export async function createMarqueeRow(
  data: Prisma.SkillMarqueeRowCreateInput,
) {
  return prisma().skillMarqueeRow.create({ data });
}

export async function updateMarqueeRow(
  id: string,
  data: Prisma.SkillMarqueeRowUpdateInput,
) {
  return prisma().skillMarqueeRow.update({ where: { id }, data });
}

export async function deleteMarqueeRow(id: string) {
  return prisma().skillMarqueeRow.delete({ where: { id } });
}

export async function reorderSkillGroups(orderedIds: string[]) {
  return prisma().$transaction(
    orderedIds.map((id, index) =>
      prisma().skillGroup.update({
        where: { id },
        data: { sortOrder: index },
      }),
    ),
  );
}

export async function reorderMarqueeRows(orderedIds: string[]) {
  return prisma().$transaction(
    orderedIds.map((id, index) =>
      prisma().skillMarqueeRow.update({
        where: { id },
        data: { sortOrder: index },
      }),
    ),
  );
}
