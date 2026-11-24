import { NextResponse } from "next/server";
import { refreshPortfolioFromRoute } from "@/server/cache/refresh-portfolio";

import { requireAdminSession } from "@/server/auth/session";
import {
  deleteMarqueeRow,
  updateMarqueeRow,
} from "@/server/repositories/skill.repository";
import { skillMarqueeUpdateSchema } from "@/server/validators/skill.schema";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    await requireAdminSession();
    const { id } = await context.params;
    const body = await request.json();
    const parsed = skillMarqueeUpdateSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }

    const row = await updateMarqueeRow(id, {
      ...parsed.data,
      ...(parsed.data.items ? { items: parsed.data.items } : {}),
    });
    refreshPortfolioFromRoute();

    return NextResponse.json(row);
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    await requireAdminSession();
    const { id } = await context.params;

    await deleteMarqueeRow(id);
    refreshPortfolioFromRoute();

    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}
