import { NextResponse } from "next/server";

import { listPublishedProjects } from "@/server/repositories/project.repository";

export async function GET() {
  try {
    const projects = await listPublishedProjects();
    return NextResponse.json(projects);
  } catch {
    return NextResponse.json(
      { error: "Failed to load projects" },
      { status: 500 },
    );
  }
}
