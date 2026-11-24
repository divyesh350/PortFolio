"use server";

import { refreshPortfolioFromAction } from "@/server/cache/refresh-portfolio";

import { requireAdminSession } from "@/server/auth/session";
import {
  createProject,
  deleteProject,
  reorderProjects,
  updateProject,
} from "@/server/repositories/project.repository";
import {
  projectCreateSchema,
  projectReorderSchema,
  projectUpdateSchema,
} from "@/server/validators/project.schema";

export async function createProjectAction(input: unknown) {
  await requireAdminSession();
  const parsed = projectCreateSchema.safeParse(input);

  if (!parsed.success) {
    return { success: false, message: "Invalid project data" };
  }

  await createProject(parsed.data);
  refreshPortfolioFromAction();

  return { success: true };
}

export async function updateProjectAction(id: string, input: unknown) {
  await requireAdminSession();
  const parsed = projectUpdateSchema.safeParse(input);

  if (!parsed.success) {
    return { success: false, message: "Invalid project data" };
  }

  await updateProject(id, parsed.data);
  refreshPortfolioFromAction();

  return { success: true };
}

export async function deleteProjectAction(id: string) {
  await requireAdminSession();
  await deleteProject(id);
  refreshPortfolioFromAction();

  return { success: true };
}

export async function reorderProjectsAction(input: unknown) {
  await requireAdminSession();
  const parsed = projectReorderSchema.safeParse(input);

  if (!parsed.success) {
    return { success: false, message: "Invalid reorder payload" };
  }

  await reorderProjects(parsed.data.orderedIds);
  refreshPortfolioFromAction();

  return { success: true };
}
