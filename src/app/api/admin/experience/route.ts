import { NextResponse } from "next/server";

import { requireAdminSession } from "@/server/auth/session";
import { refreshPortfolioFromRoute } from "@/server/cache/refresh-portfolio";
import {
  createExperience,
  listAllExperiences,
} from "@/server/repositories/experience.repository";
import { experienceCreateSchema } from "@/server/validators/experience.schema";

export async function GET() {
  try {
    await requireAdminSession();
    const experiences = await listAllExperiences();
    return NextResponse.json(experiences);
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}

export async function POST(request: Request) {
  try {
    await requireAdminSession();
    const body = await request.json();
    const parsed = experienceCreateSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }

    const experience = await createExperience(parsed.data);
    refreshPortfolioFromRoute();

    return NextResponse.json(experience, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}
