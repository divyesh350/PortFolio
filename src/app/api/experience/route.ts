import { NextResponse } from "next/server";

import { listPublishedExperiences } from "@/server/repositories/experience.repository";

export async function GET() {
  try {
    const experiences = await listPublishedExperiences();
    return NextResponse.json(experiences);
  } catch {
    return NextResponse.json(
      { error: "Failed to load experience" },
      { status: 500 },
    );
  }
}
