import { NextResponse } from "next/server";
import { refreshPortfolioFromRoute } from "@/server/cache/refresh-portfolio";

import { requireAdminSession } from "@/server/auth/session";
import {
  deleteSkillGroup,
  updateSkillGroup,
} from "@/server/repositories/skill.repository";
import { skillGroupUpdateSchema } from "@/server/validators/skill.schema";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    await requireAdminSession();
    const { id } = await context.params;
    const body = await request.json();
    const parsed = skillGroupUpdateSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }

    const group = await updateSkillGroup(id, parsed.data);
    refreshPortfolioFromRoute();

    return NextResponse.json(group);
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    await requireAdminSession();
    const { id } = await context.params;

    await deleteSkillGroup(id);
    refreshPortfolioFromRoute();

    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}
