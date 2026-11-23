"use server";

import { refreshPortfolioFromAction } from "@/server/cache/refresh-portfolio";

import { requireAdminSession } from "@/server/auth/session";
import {
  createMarqueeRow,
  createSkillGroup,
  deleteMarqueeRow,
  deleteSkillGroup,
  reorderMarqueeRows,
  reorderSkillGroups,
  updateMarqueeRow,
  updateSkillGroup,
} from "@/server/repositories/skill.repository";
import {
  reorderSchema,
  skillGroupCreateSchema,
  skillGroupUpdateSchema,
  skillMarqueeCreateSchema,
  skillMarqueeUpdateSchema,
} from "@/server/validators/skill.schema";


export async function createSkillGroupAction(input: unknown) {
  await requireAdminSession();
  const parsed = skillGroupCreateSchema.safeParse(input);

  if (!parsed.success) {
    return { success: false, message: "Invalid skill group data" };
  }

  await createSkillGroup(parsed.data);
  refreshPortfolioFromAction();

  return { success: true };
}

export async function updateSkillGroupAction(id: string, input: unknown) {
  await requireAdminSession();
  const parsed = skillGroupUpdateSchema.safeParse(input);

  if (!parsed.success) {
    return { success: false, message: "Invalid skill group data" };
  }

  await updateSkillGroup(id, parsed.data);
  refreshPortfolioFromAction();

  return { success: true };
}

export async function deleteSkillGroupAction(id: string) {
  await requireAdminSession();
  await deleteSkillGroup(id);
  refreshPortfolioFromAction();

  return { success: true };
}

export async function reorderSkillGroupsAction(input: unknown) {
  await requireAdminSession();
  const parsed = reorderSchema.safeParse(input);

  if (!parsed.success) {
    return { success: false, message: "Invalid reorder payload" };
  }

  await reorderSkillGroups(parsed.data.orderedIds);
  refreshPortfolioFromAction();

  return { success: true };
}

export async function createMarqueeRowAction(input: unknown) {
  await requireAdminSession();
  const parsed = skillMarqueeCreateSchema.safeParse(input);

  if (!parsed.success) {
    return { success: false, message: "Invalid marquee row data" };
  }

  await createMarqueeRow({
    ...parsed.data,
    items: parsed.data.items,
  });
  refreshPortfolioFromAction();

  return { success: true };
}

export async function updateMarqueeRowAction(id: string, input: unknown) {
  await requireAdminSession();
  const parsed = skillMarqueeUpdateSchema.safeParse(input);

  if (!parsed.success) {
    return { success: false, message: "Invalid marquee row data" };
  }

  await updateMarqueeRow(id, {
    ...parsed.data,
    ...(parsed.data.items ? { items: parsed.data.items } : {}),
  });
  refreshPortfolioFromAction();

  return { success: true };
}

export async function deleteMarqueeRowAction(id: string) {
  await requireAdminSession();
  await deleteMarqueeRow(id);
  refreshPortfolioFromAction();

  return { success: true };
}

export async function reorderMarqueeRowsAction(input: unknown) {
  await requireAdminSession();
  const parsed = reorderSchema.safeParse(input);

  if (!parsed.success) {
    return { success: false, message: "Invalid reorder payload" };
  }

  await reorderMarqueeRows(parsed.data.orderedIds);
  refreshPortfolioFromAction();

  return { success: true };
}