import { NextResponse } from "next/server";

import { requireAdminSession } from "@/server/auth/session";
import { refreshPortfolioFromRoute } from "@/server/cache/refresh-portfolio";
import {
  deleteExperience,
  updateExperience,
} from "@/server/repositories/experience.repository";
import { experienceUpdateSchema } from "@/server/validators/experience.schema";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    await requireAdminSession();
    const { id } = await context.params;
    const body = await request.json();
    const parsed = experienceUpdateSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }

    const experience = await updateExperience(id, parsed.data);
    refreshPortfolioFromRoute();

    return NextResponse.json(experience);
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    await requireAdminSession();
    const { id } = await context.params;

    await deleteExperience(id);
    refreshPortfolioFromRoute();

    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}
