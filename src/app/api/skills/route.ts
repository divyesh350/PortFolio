import { NextResponse } from "next/server";

import {
  listPublishedMarqueeRows,
  listPublishedSkillGroups,
} from "@/server/repositories/skill.repository";

export async function GET() {
  try {
    const [groups, rows] = await Promise.all([
      listPublishedSkillGroups(),
      listPublishedMarqueeRows(),
    ]);

    return NextResponse.json({ skillGroups: groups, marqueeRows: rows });
  } catch {
    return NextResponse.json(
      { error: "Failed to load skills" },
      { status: 500 },
    );
  }
}
