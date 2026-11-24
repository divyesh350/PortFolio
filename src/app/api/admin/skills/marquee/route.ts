import { NextResponse } from "next/server";
import { refreshPortfolioFromRoute } from "@/server/cache/refresh-portfolio";

import { requireAdminSession } from "@/server/auth/session";
import {
  createMarqueeRow,
  listAllMarqueeRows,
} from "@/server/repositories/skill.repository";
import { skillMarqueeCreateSchema } from "@/server/validators/skill.schema";

export async function GET() {
  try {
    await requireAdminSession();
    const rows = await listAllMarqueeRows();
    return NextResponse.json(rows);
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}

export async function POST(request: Request) {
  try {
    await requireAdminSession();
    const body = await request.json();
    const parsed = skillMarqueeCreateSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }

    const row = await createMarqueeRow({
      ...parsed.data,
      items: parsed.data.items,
    });
    refreshPortfolioFromRoute();

    return NextResponse.json(row, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}
