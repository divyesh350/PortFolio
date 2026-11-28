/**
 * @file dossier-life-os-appendix.ts
 * @description Deterministic `# Life OS Hierarchy` appendix for the master dossier.
 */

import { getPrisma } from "@/server/db/prisma";
import { stripInternalIds } from "../formatters/outbound-formatter";
import { listLifeAreas, listWorkspaceProjects } from "./life-os-repository";
import { listGoalsTree } from "./life-os-service";

/**
 * Builds the Life OS hierarchy section appended after Gemini's five core headings.
 */
const EMPTY_APPENDIX = ["", "# Life OS Hierarchy", "None recorded yet."].join(
  "\n",
);

export async function buildLifeOsHierarchyMarkdown(): Promise<string> {
  if (!process.env.DATABASE_URL?.trim()) {
    return EMPTY_APPENDIX;
  }

  const prisma = getPrisma();
  try {
    const [tree, areas, projects] = await Promise.all([
      listGoalsTree(undefined, prisma as never).catch(() => ({
        flatGoals: [] as Array<{ title: string }>,
      })),
      listLifeAreas({}, prisma as never).catch(() => []),
      listWorkspaceProjects({ status: "active" }, prisma as never).catch(
        () => [],
      ),
    ]);

    const areaLines =
      areas.length > 0
        ? areas
            .slice(0, 12)
            .map((a) => `- **${a.name}** (\`${a.slug}\`)`)
            .join("\n")
        : "None recorded yet.";

    const goalLines =
      tree.flatGoals.length > 0
        ? tree.flatGoals
            .slice(0, 12)
            .map((g) => `- ${stripInternalIds(g.title)}`)
            .join("\n")
        : "None recorded yet.";

    const projectLines =
      projects.length > 0
        ? projects
            .slice(0, 12)
            .map((p) => `- ${stripInternalIds(p.title)}`)
            .join("\n")
        : "None recorded yet.";

    return stripInternalIds(
      [
        "",
        "# Life OS Hierarchy",
        "## Life Areas",
        areaLines,
        "",
        "## Active Goals",
        goalLines,
        "",
        "## Workspace Projects",
        projectLines,
      ].join("\n"),
    );
  } catch {
    return EMPTY_APPENDIX;
  }
}
