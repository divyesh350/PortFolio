import { getPrisma } from "@/server/db/prisma";
import { getStateSummary } from "@/server/jarvis/state-query-service";
import { DEFAULT_COMMAND_CENTER_LAYOUT } from "./command-center-layout";

export interface CommandCenterSnapshot {
  layout: typeof DEFAULT_COMMAND_CENTER_LAYOUT;
  dashboardTimezones: string[];
  pinnedMicroApps: Array<Record<string, unknown>>;
  artifacts: Array<{
    id: string;
    title: string;
    kind: string;
    summary?: string | null;
    createdAt: string;
  }>;
  skills: Array<{
    slug: string;
    name: string;
    defaultModel: string;
    defaultEffort: string;
    lastRunStatus?: string | null;
  }>;
  routines: Array<{
    id: string;
    name: string;
    kind: string;
    startTime: string;
    skillSlug?: string | null;
    skillEffort?: string | null;
    isPaused: boolean;
    lastRunStatus?: string | null;
  }>;
  inboxTriage: Array<Record<string, unknown>>;
  todayPulse: Awaited<ReturnType<typeof getStateSummary>>;
}

export async function getCommandCenterSnapshot(): Promise<CommandCenterSnapshot> {
  const prisma = getPrisma();
  const settings = await prisma.jarvisSettings.findFirst();
  const tenantId = settings?.tenantId ?? "default";

  const [artifacts, skills, routines] = await Promise.all([
    prisma.jarvisArtifact.findMany({
      where: { tenantId, isArchived: false },
      orderBy: { createdAt: "desc" },
      take: 24,
      select: {
        id: true,
        title: true,
        kind: true,
        summary: true,
        createdAt: true,
      },
    }),
    prisma.jarvisSkill.findMany({
      where: { tenantId, isPinnedToDeck: true },
      orderBy: { name: "asc" },
      take: 20,
    }),
    prisma.scheduleWindow.findMany({
      where: { tenantId, isActive: true },
      orderBy: { startTime: "asc" },
      take: 8,
    }),
  ]);

  const layout =
    (settings?.commandCenterLayoutJson as
      typeof DEFAULT_COMMAND_CENTER_LAYOUT | null) ??
    DEFAULT_COMMAND_CENTER_LAYOUT;

  const pulse = await getStateSummary({
    includeServiceHealth: true,
    includeSetup: true,
  });

  return {
    layout,
    dashboardTimezones: (settings?.dashboardTimezonesJson as
      string[] | null) ?? ["Asia/Kolkata", "UTC", "America/Los_Angeles"],
    pinnedMicroApps:
      (settings?.pinnedMicroAppsJson as Array<
        Record<string, unknown>
      > | null) ?? [],
    artifacts: artifacts.map((a) => ({
      ...a,
      createdAt: a.createdAt.toISOString(),
    })),
    skills: skills.map((s) => ({
      slug: s.slug,
      name: s.name,
      defaultModel: s.defaultModel,
      defaultEffort: s.defaultEffort,
      lastRunStatus: s.lastRunStatus,
    })),
    routines: routines.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      startTime: r.startTime,
      skillSlug: r.skillSlug,
      skillEffort: r.skillEffort,
      isPaused: r.isPaused,
      lastRunStatus: r.lastRunStatus,
    })),
    inboxTriage: [],
    todayPulse: pulse,
  };
}
