import { NextResponse } from "next/server";

import { requireAdminSession } from "@/server/auth/session";
import {
  createProject,
  listAllProjects,
} from "@/server/repositories/project.repository";
import { projectCreateSchema } from "@/server/validators/project.schema";
import { refreshPortfolioFromRoute } from "@/server/cache/refresh-portfolio";

export async function GET() {
  try {
    await requireAdminSession();
    const projects = await listAllProjects();
    return NextResponse.json(projects);
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}

export async function POST(request: Request) {
  try {
    await requireAdminSession();
    const body = await request.json();
    const parsed = projectCreateSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }

    const project = await createProject(parsed.data);
    refreshPortfolioFromRoute();

    return NextResponse.json(project, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}
