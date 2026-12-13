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
  lifecycleStage?: string;
  testSuccessCount?: number;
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
  engine?: string;
  source?: "system" | "user";
  nextInMinutes?: number;
}

export type CommandCenterPlane = "tenant" | "owner_personal" | "owner_hq";

export interface CommandCenterProps {
  plane?: CommandCenterPlane;
  layoutEndpoint?: string;
  chatHref?: string;
  initial: {
    plane?: CommandCenterPlane;
    layout: typeof DEFAULT_COMMAND_CENTER_LAYOUT;
    dashboardTimezones?: string[];
    pinnedMicroApps?: Array<Record<string, unknown>>;
    artifacts: ArtifactCard[];
    skills?: SkillCard[];
    ownerSkills?: SkillCard[];
    routines: RoutineCard[];
    calendarAgenda?: Array<{ id?: string; title?: string; start?: string }>;
    inboxTriage?: Array<Record<string, unknown>>;
    todayPulse?: StateSummaryPayload;
    platformPulse?: Record<string, unknown>;
    browserFleet?: Array<Record<string, string>>;
    tenantFunnel?: Record<string, unknown>;
    entitlements?: Record<string, unknown>;
  };
}
