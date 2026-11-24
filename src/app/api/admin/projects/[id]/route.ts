import { NextResponse } from "next/server";
import { refreshPortfolioFromRoute } from "@/server/cache/refresh-portfolio";

import { requireAdminSession } from "@/server/auth/session";
import {
  deleteProject,
  updateProject,
} from "@/server/repositories/project.repository";
import { projectUpdateSchema } from "@/server/validators/project.schema";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    await requireAdminSession();
    const { id } = await context.params;
    const body = await request.json();
    const parsed = projectUpdateSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }

    const project = await updateProject(id, parsed.data);
    refreshPortfolioFromRoute();

    return NextResponse.json(project);
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    await requireAdminSession();
    const { id } = await context.params;

    await deleteProject(id);
    refreshPortfolioFromRoute();

    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}
