import type { StateSummaryPayload } from "@/server/jarvis/state-query-service";
import type { DEFAULT_COMMAND_CENTER_LAYOUT } from "@/server/jarvis/v13/command-center-layout";

export interface ArtifactCard {
  id: string;
  title: string;
  kind: string;
  summary?: string | null;
  createdAt: string;
}

export interface SkillCard {
  slug: string;
  name: string;
  description?: string;
  defaultModel: string;
  defaultEffort: string;
  lastRunStatus?: string | null;
}

export interface RoutineCard {
  id: string;
  name: string;
  kind: string;
  startTime: string;
  skillSlug?: string | null;
  skillEffort?: string | null;
  isPaused: boolean;
  lastRunStatus?: string | null;
}

export interface CommandCenterProps {
  initial: {
    layout: typeof DEFAULT_COMMAND_CENTER_LAYOUT;
    dashboardTimezones: string[];
    pinnedMicroApps: Array<Record<string, unknown>>;
    artifacts: ArtifactCard[];
    skills: SkillCard[];
    routines: RoutineCard[];
    inboxTriage: Array<Record<string, unknown>>;
    todayPulse: StateSummaryPayload;
  };
}
