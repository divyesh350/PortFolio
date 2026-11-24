import { NextResponse } from "next/server";
import { refreshPortfolioFromRoute } from "@/server/cache/refresh-portfolio";

import { requireAdminSession } from "@/server/auth/session";
import {
  createSkillGroup,
  listAllSkillGroups,
} from "@/server/repositories/skill.repository";
import { skillGroupCreateSchema } from "@/server/validators/skill.schema";

export async function GET() {
  try {
    await requireAdminSession();
    const groups = await listAllSkillGroups();
    return NextResponse.json(groups);
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}

export async function POST(request: Request) {
  try {
    await requireAdminSession();
    const body = await request.json();
    const parsed = skillGroupCreateSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }

    const group = await createSkillGroup(parsed.data);
    refreshPortfolioFromRoute();

    return NextResponse.json(group, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}
