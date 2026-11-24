import { NextResponse } from "next/server";
import { refreshPortfolioFromRoute } from "@/server/cache/refresh-portfolio";

import { requireAdminSession } from "@/server/auth/session";
import { reorderProjects } from "@/server/repositories/project.repository";
import { projectReorderSchema } from "@/server/validators/project.schema";

export async function POST(request: Request) {
  try {
    await requireAdminSession();
    const body = await request.json();
    const parsed = projectReorderSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }

    await reorderProjects(parsed.data.orderedIds);
    refreshPortfolioFromRoute();

    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}
