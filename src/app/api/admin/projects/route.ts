import { NextResponse } from "next/server";

import { requireAdminSession } from "@/server/auth/session";
import {
  createProject,
  listAllProjects,
} from "@/server/repositories/project.repository";
import { projectCreateSchema } from "@/server/validators/project.schema";
import { refreshPortfolioFromRoute } from "@/server/cache/refresh-portfolio";

import {
  computeProjectContentHash,
  computeProjectExternalKey,
  findPossibleProjectMatches,
} from "@/server/jarvis/content-integrity";
import { slugify } from "@/lib/slugify";

export async function GET() {
  try {
    await requireAdminSession();
    const projects = await listAllProjects();
    return NextResponse.json(projects);
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}

export async function POST(request: Request) {
  try {
    await requireAdminSession();
    const body = await request.json();
    const parsed = projectCreateSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }

    const confirmDuplicate = Boolean(
      (body as { confirmDuplicate?: boolean } | null)?.confirmDuplicate,
    );
    if (!confirmDuplicate) {
      const existing = await listAllProjects();
      const matches = findPossibleProjectMatches(
        { title: parsed.data.title, techStack: parsed.data.techStack },
        existing,
        0.55,
      );
      if (matches.length > 0) {
        return NextResponse.json(
          {
            error: `Possible duplicate of existing project "${matches[0]!.candidate.title}".`,
            warning: "possible_duplicate",
            matches: matches.slice(0, 3).map((m) => ({
              id: m.candidate.id,
              title: m.candidate.title,
              slug: m.candidate.slug,
              score: m.score,
              reason: m.reason,
            })),
          },
          { status: 409 },
        );
      }
    }

    const project = await createProject({
      ...parsed.data,
      externalKey: computeProjectExternalKey(
        parsed.data.title,
        parsed.data.slug || slugify(parsed.data.title),
      ),
      contentHash: computeProjectContentHash({
        title: parsed.data.title,
        summary: parsed.data.summary,
        techStack: parsed.data.techStack,
      }),
    });
    refreshPortfolioFromRoute();

    return NextResponse.json(project, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}
