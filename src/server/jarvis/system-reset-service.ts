/**
 * @file system-reset-service.ts
 * @description Selective JARVIS / Life OS factory reset with a strict category allowlist.
 *              Secrets, JarvisSettings, admin auth, and public portfolio CMS tables are never
 *              deletable via this module.
 *
 * @responsibilities
 * - Return live row counts per resettable category (`getSystemResetPreview`).
 * - Execute transactional deletes, persona v1 re-seed, post-commit B2 cleanup, and targeted Redis invalidation.
 *
 * @dependencies
 * - zod, @/server/db/prisma, default-persona, b2-client, hot-cache keys, rolling-summary, web-reminder-inbox, dossier-cache, feedback-service
 *
 * @usedBy
 * - src/app/api/admin/system/reset/route.ts
 */

import { z } from "zod";

import { getPrisma } from "@/server/db/prisma";
import {
  DEFAULT_JARVIS_PERSONA_PROMPT,
  DEFAULT_JARVIS_PERSONA_SUMMARY,
  DEFAULT_JARVIS_PERSONA_VERSION,
} from "./default-persona";
import { feedbackHotCacheKey } from "./feedback-service";
import { JARVIS_ROLLING_SUMMARY_KEY } from "./graph/rolling-summary";
import {
  JARVIS_HOT_PERSONA_KEY,
  JARVIS_HOT_PROFILE_KEY,
  JARVIS_HOT_RULES_KEY,
} from "./hot-cache";
import { JARVIS_HOT_DOSSIER_KEY } from "./rag/dossier-cache";
import { deleteB2Object, TRAINING_LATEST_B2_KEYS } from "./storage/b2-client";
import { getUpstashRedisClient } from "./circuit-breaker";
import { WEB_REMINDERS_INBOX_KEY } from "./web-reminder-inbox";

/** Prisma delegate names that must never appear in reset operations (structural guard for tests). */
export const PROTECTED_PRISMA_DELEGATES = [
  "providerSecret",
  "adminUser",
  "jarvisSettings",
  "project",
  "experience",
  "skillGroup",
  "skillMarqueeRow",
  "browserSiteConfig",
  "browserProviderConfig",
  "siteConnection",
  "sessionVaultEntry",
] as const;

/** Redis key prefixes or exact keys that must never be deleted by reset. */
export const PROTECTED_REDIS_KEY_PATTERNS = [
  "jarvis:hot:keys:v1",
  "jarvis:hot:settings:v1",
  "jarvis:google:access-token:v1",
  "cooldown:",
  "voice:usage:murf:",
  "jobs:usage:inngest:",
] as const;

export const PENDING_SLOT_REDIS_KEYS = [
  "jarvis:pending-slot:web",
  "jarvis:pending-slot:telegram",
  "jarvis:pending-slot:voice",
] as const;

export const RESET_CATEGORY_KEYS = [
  "chat_proposals",
  "persona_rules",
  "brain_memory",
  "training_feedback",
  "areas_goals_projects",
  "tasks",
  "habits",
  "finance",
  "career_pipeline",
  "schedules_alerts",
  "usage_logs",
  "resumes",
] as const;

export type ResetCategoryKey = (typeof RESET_CATEGORY_KEYS)[number];

/** Default checked categories for "Start Training Fresh" preset (1–10, excludes usage_logs & resumes). */
export const START_TRAINING_FRESH_CATEGORIES: ResetCategoryKey[] = [
  "chat_proposals",
  "persona_rules",
  "brain_memory",
  "training_feedback",
  "areas_goals_projects",
  "tasks",
  "habits",
  "finance",
  "career_pipeline",
  "schedules_alerts",
];

export const RESET_CATEGORY_META: Record<
  ResetCategoryKey,
  { label: string; tables: string[]; group: string }
> = {
  chat_proposals: {
    label: "Chat transcripts & proposals",
    tables: ["JarvisMessage", "JarvisProposal"],
    group: "AI Brain",
  },
  persona_rules: {
    label: "Persona & learned rules",
    tables: ["PersonaRule", "PersonaConfig"],
    group: "AI Brain",
  },
  brain_memory: {
    label: "Brain knowledge & vector docs",
    tables: ["KnowledgeEmbedding"],
    group: "AI Brain",
  },
  training_feedback: {
    label: "Self-training vault, feedback & failures",
    tables: ["TrainingArtifact", "AgentFeedback", "TurnFailure"],
    group: "AI Brain",
  },
  areas_goals_projects: {
    label: "Life areas, goals & projects",
    tables: ["LifeArea", "LifeGoal", "WorkspaceProject"],
    group: "Life OS",
  },
  tasks: {
    label: "Tasks & subtasks",
    tables: ["TaskSubtask", "JarvisTask"],
    group: "Life OS",
  },
  habits: {
    label: "Habits & streak history",
    tables: ["HabitLog", "HabitDefinition"],
    group: "Life OS",
  },
  finance: {
    label: "Personal finance",
    tables: ["FinanceEntry", "FinanceBudget", "RecurringCommitment"],
    group: "Life OS",
  },
  career_pipeline: {
    label: "Career pipeline & scout queue",
    tables: ["JobApplication", "BrowserSession"],
    group: "Life OS",
  },
  schedules_alerts: {
    label: "Schedules, reminders & alerts",
    tables: [
      "BriefingDispatch",
      "ScheduleWindow",
      "Reminder",
      "JarvisNotification",
      "CronRunLog",
    ],
    group: "Operations",
  },
  usage_logs: {
    label: "LLM usage & telemetry logs",
    tables: ["LlmUsageLog"],
    group: "Operations",
  },
  resumes: {
    label: "Uploaded resume PDFs",
    tables: ["ResumeDocument"],
    group: "Operations",
  },
};

const FEEDBACK_AGENTS_FOR_CACHE = [
  "OpsAgent",
  "FinanceAgent",
  "VoiceAgent",
  "ResearchAgent",
  "StrategyAgent",
  "BrainAgent",
] as const;

export const resetSelectionSchema = z.object({
  categories: z
    .array(z.enum(RESET_CATEGORY_KEYS))
    .min(1, "Select at least one category to reset."),
  confirmText: z.literal("RESET"),
});

export interface ResetCategoryPreview {
  key: ResetCategoryKey;
  label: string;
  tables: string[];
  group: string;
  count: number;
  defaultSelected: boolean;
}

export interface SystemResetPreview {
  categories: ResetCategoryPreview[];
  protectedSummary: string[];
}

export interface CategoryDeletionCounts {
  [key: string]: number;
}

export interface SystemResetReceipt {
  ok: true;
  categories: ResetCategoryKey[];
  deleted: CategoryDeletionCounts;
  tasksUnlinked: number;
  habitsUnlinked: number;
  personaReseeded: boolean;
  b2Deleted: number;
  b2Failed: number;
  redisKeysDeleted: string[];
  resumePathRevalidated: boolean;
}

type TransactionClient = Omit<
  ReturnType<typeof getPrisma>,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends"
>;

export interface SystemResetDeps {
  prisma?: ReturnType<typeof getPrisma>;
  deleteB2?: (key: string) => Promise<{ deleted: boolean }>;
  redisDel?: (keys: string[]) => Promise<void>;
  revalidatePath?: (path: string) => void;
}

function uniqueNonEmptyB2Keys(
  keys: Array<string | null | undefined>,
): string[] {
  const seen = new Set<string>();
  for (const raw of keys) {
    const k = raw?.trim();
    if (!k || seen.has(k)) continue;
    seen.add(k);
  }
  return [...seen];
}

/**
 * Builds the explicit Redis key list to delete for selected categories.
 * Never includes protected keys/settings/quota/cooldown prefixes.
 */
export function buildRedisKeysForCategories(
  selected:
    | ReadonlySet<ResetCategoryKey>
    | readonly ResetCategoryKey[]
    | ResetCategoryKey[],
): string[] {
  const set =
    selected instanceof Set ? selected : new Set<ResetCategoryKey>(selected);
  const keys: string[] = [];

  if (set.has("chat_proposals")) {
    keys.push(JARVIS_ROLLING_SUMMARY_KEY, ...PENDING_SLOT_REDIS_KEYS);
  }
  if (set.has("persona_rules")) {
    keys.push(JARVIS_HOT_PERSONA_KEY, JARVIS_HOT_RULES_KEY);
  }
  if (set.has("training_feedback")) {
    keys.push(JARVIS_HOT_DOSSIER_KEY);
    for (const agent of FEEDBACK_AGENTS_FOR_CACHE) {
      keys.push(feedbackHotCacheKey(agent));
    }
  }
  if (
    set.has("areas_goals_projects") ||
    set.has("tasks") ||
    set.has("habits") ||
    set.has("finance") ||
    set.has("schedules_alerts")
  ) {
    if (!keys.includes(JARVIS_HOT_PROFILE_KEY)) {
      keys.push(JARVIS_HOT_PROFILE_KEY);
    }
  }
  if (set.has("schedules_alerts")) {
    keys.push(WEB_REMINDERS_INBOX_KEY);
  }

  return keys.filter(
    (key) =>
      !PROTECTED_REDIS_KEY_PATTERNS.some(
        (pattern) => key === pattern || key.startsWith(pattern),
      ),
  );
}

async function countForCategory(
  prisma: ReturnType<typeof getPrisma>,
  key: ResetCategoryKey,
): Promise<number> {
  switch (key) {
    case "chat_proposals": {
      const [a, b] = await Promise.all([
        prisma.jarvisMessage.count(),
        prisma.jarvisProposal.count(),
      ]);
      return a + b;
    }
    case "persona_rules": {
      const [a, b] = await Promise.all([
        prisma.personaRule.count(),
        prisma.personaConfig.count(),
      ]);
      return a + b;
    }
    case "brain_memory":
      return prisma.knowledgeEmbedding.count();
    case "training_feedback": {
      const turnFailureDelegate = (
        prisma as unknown as {
          turnFailure?: { count(): Promise<number> };
        }
      ).turnFailure;
      const [a, b, c] = await Promise.all([
        prisma.trainingArtifact.count(),
        prisma.agentFeedback.count(),
        turnFailureDelegate ? turnFailureDelegate.count() : Promise.resolve(0),
      ]);
      return a + b + c;
    }
    case "areas_goals_projects": {
      const [a, b, c] = await Promise.all([
        prisma.lifeArea.count(),
        prisma.lifeGoal.count(),
        prisma.workspaceProject.count(),
      ]);
      return a + b + c;
    }
    case "tasks": {
      const [a, b] = await Promise.all([
        prisma.taskSubtask.count(),
        prisma.jarvisTask.count(),
      ]);
      return a + b;
    }
    case "habits": {
      const [a, b] = await Promise.all([
        prisma.habitLog.count(),
        prisma.habitDefinition.count(),
      ]);
      return a + b;
    }
    case "finance": {
      const [a, b, c] = await Promise.all([
        prisma.financeEntry.count(),
        prisma.financeBudget.count(),
        prisma.recurringCommitment.count(),
      ]);
      return a + b + c;
    }
    case "career_pipeline":
      return prisma.jobApplication.count();
    case "schedules_alerts": {
      const [a, b, c, d, e] = await Promise.all([
        prisma.briefingDispatch.count(),
        prisma.scheduleWindow.count(),
        prisma.reminder.count(),
        prisma.jarvisNotification.count(),
        prisma.cronRunLog.count(),
      ]);
      return a + b + c + d + e;
    }
    case "usage_logs":
      return prisma.llmUsageLog.count();
    case "resumes":
      return prisma.resumeDocument.count();
    default:
      return 0;
  }
}

export async function getSystemResetPreview(
  prismaOverride?: ReturnType<typeof getPrisma>,
): Promise<SystemResetPreview> {
  const prisma = prismaOverride ?? getPrisma();
  const defaultSet = new Set(START_TRAINING_FRESH_CATEGORIES);

  const categories = await Promise.all(
    RESET_CATEGORY_KEYS.map(async (key) => {
      const meta = RESET_CATEGORY_META[key];
      const count = await countForCategory(prisma, key);
      return {
        key,
        label: meta.label,
        tables: meta.tables,
        group: meta.group,
        count,
        defaultSelected: defaultSet.has(key),
      };
    }),
  );

  return {
    categories,
    protectedSummary: [
      "All API keys & integration secrets",
      "Google Workspace OAuth tokens & connected email",
      "Admin login credentials",
      "Voice, model, salutation & orchestration settings",
      "Public portfolio CMS (projects, experience, skills)",
    ],
  };
}

async function collectB2KeysBeforeDelete(
  prisma: ReturnType<typeof getPrisma>,
  selected: Set<ResetCategoryKey>,
): Promise<string[]> {
  const keys: Array<string | null | undefined> = [];

  if (selected.has("brain_memory")) {
    const rows = await prisma.knowledgeEmbedding.findMany({
      where: { b2ObjectKey: { not: null } },
      select: { b2ObjectKey: true },
    });
    keys.push(...rows.map((r) => r.b2ObjectKey));
  }

  if (selected.has("training_feedback")) {
    const artifacts = await prisma.trainingArtifact.findMany({
      select: { dossierB2Key: true, sftB2Key: true, dpoB2Key: true },
    });
    for (const a of artifacts) {
      keys.push(a.dossierB2Key, a.sftB2Key, a.dpoB2Key);
    }
    keys.push(
      TRAINING_LATEST_B2_KEYS.dossier,
      TRAINING_LATEST_B2_KEYS.sft,
      TRAINING_LATEST_B2_KEYS.dpo,
    );
  }

  if (selected.has("career_pipeline")) {
    const jobs = await prisma.jobApplication.findMany({
      where: { proofB2Key: { not: null } },
      select: { proofB2Key: true },
    });
    keys.push(...jobs.map((j) => j.proofB2Key));
    const browserSessions = (
      prisma as {
        browserSession?: {
          findMany(
            args: unknown,
          ): Promise<
            Array<{ proofKey: string | null; lastScreenshotKey: string | null }>
          >;
        };
      }
    ).browserSession;
    if (browserSessions) {
      const shots = await browserSessions.findMany({
        select: { proofKey: true, lastScreenshotKey: true },
      });
      for (const shot of shots)
        keys.push(shot.proofKey, shot.lastScreenshotKey);
    }
  }

  if (selected.has("resumes")) {
    const resumes = await prisma.resumeDocument.findMany({
      where: { b2ObjectKey: { not: null } },
      select: { b2ObjectKey: true },
    });
    keys.push(...resumes.map((r) => r.b2ObjectKey));
  }

  return uniqueNonEmptyB2Keys(keys);
}

async function runCategoryDeletes(
  tx: TransactionClient,
  selected: Set<ResetCategoryKey>,
  deleted: CategoryDeletionCounts,
): Promise<{
  tasksUnlinked: number;
  habitsUnlinked: number;
  personaReseeded: boolean;
}> {
  let tasksUnlinked = 0;
  let habitsUnlinked = 0;
  let personaReseeded = false;

  if (selected.has("areas_goals_projects") && !selected.has("tasks")) {
    const taskResult = await tx.jarvisTask.updateMany({
      data: { goalId: null, workspaceProjectId: null },
    });
    tasksUnlinked = taskResult.count;
  }

  if (selected.has("areas_goals_projects") && !selected.has("habits")) {
    const habitResult = await tx.habitDefinition.updateMany({
      data: { areaId: null, goalId: null },
    });
    habitsUnlinked = habitResult.count;
  }

  if (selected.has("chat_proposals")) {
    const proposals = await tx.jarvisProposal.deleteMany();
    const messages = await tx.jarvisMessage.deleteMany();
    deleted.chat_proposals = proposals.count + messages.count;
  }

  if (selected.has("tasks")) {
    const subtasks = await tx.taskSubtask.deleteMany();
    const tasks = await tx.jarvisTask.deleteMany();
    deleted.tasks = subtasks.count + tasks.count;
  }

  if (selected.has("habits")) {
    const logs = await tx.habitLog.deleteMany();
    const defs = await tx.habitDefinition.deleteMany();
    deleted.habits = logs.count + defs.count;
  }

  if (selected.has("areas_goals_projects")) {
    const projects = await tx.workspaceProject.deleteMany();
    await tx.lifeGoal.updateMany({ data: { parentGoalId: null } });
    const goals = await tx.lifeGoal.deleteMany();
    const areas = await tx.lifeArea.deleteMany();
    deleted.areas_goals_projects = projects.count + goals.count + areas.count;
  }

  if (selected.has("finance")) {
    const entries = await tx.financeEntry.deleteMany();
    const budgets = await tx.financeBudget.deleteMany();
    const recurring = await tx.recurringCommitment.deleteMany();
    deleted.finance = entries.count + budgets.count + recurring.count;
  }

  if (selected.has("career_pipeline")) {
    const browserSessions = (
      tx as {
        browserSession?: { deleteMany(): Promise<{ count: number }> };
      }
    ).browserSession;
    const sessions = browserSessions
      ? await browserSessions.deleteMany()
      : { count: 0 };
    const jobs = await tx.jobApplication.deleteMany();
    deleted.career_pipeline = sessions.count + jobs.count;
  }

  if (selected.has("schedules_alerts")) {
    const briefings = await tx.briefingDispatch.deleteMany();
    const windows = await tx.scheduleWindow.deleteMany();
    const reminders = await tx.reminder.deleteMany();
    const notifications = await tx.jarvisNotification.deleteMany();
    const cronLogs = await tx.cronRunLog.deleteMany();
    deleted.schedules_alerts =
      briefings.count +
      windows.count +
      reminders.count +
      notifications.count +
      cronLogs.count;
  }

  if (selected.has("usage_logs")) {
    const usage = await tx.llmUsageLog.deleteMany();
    deleted.usage_logs = usage.count;
  }

  if (selected.has("brain_memory")) {
    const mem = await tx.knowledgeEmbedding.deleteMany();
    deleted.brain_memory = mem.count;
  }

  if (selected.has("training_feedback")) {
    const feedback = await tx.agentFeedback.deleteMany();
    const training = await tx.trainingArtifact.deleteMany();
    const turnFailureDelegate = (
      tx as unknown as {
        turnFailure?: { deleteMany(): Promise<{ count: number }> };
      }
    ).turnFailure;
    const failures = turnFailureDelegate
      ? await turnFailureDelegate.deleteMany()
      : { count: 0 };
    deleted.training_feedback =
      feedback.count + training.count + failures.count;
  }

  if (selected.has("resumes")) {
    const resumes = await tx.resumeDocument.deleteMany();
    deleted.resumes = resumes.count;
  }

  if (selected.has("persona_rules")) {
    const rules = await tx.personaRule.deleteMany();
    const configs = await tx.personaConfig.deleteMany();
    await tx.personaConfig.create({
      data: {
        version: DEFAULT_JARVIS_PERSONA_VERSION,
        systemPrompt: DEFAULT_JARVIS_PERSONA_PROMPT,
        changeSummary: DEFAULT_JARVIS_PERSONA_SUMMARY,
        isActive: true,
      },
    });
    deleted.persona_rules = rules.count + configs.count;
    personaReseeded = true;
  }

  return { tasksUnlinked, habitsUnlinked, personaReseeded };
}

export async function executeSelectiveSystemReset(
  input: z.infer<typeof resetSelectionSchema>,
  deps: SystemResetDeps = {},
): Promise<SystemResetReceipt> {
  const parsed = resetSelectionSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]?.message ?? "Invalid reset payload.";
    throw new Error(issue);
  }

  const { categories, confirmText } = parsed.data;
  if (confirmText !== "RESET") {
    throw new Error('Type "RESET" to confirm.');
  }

  const selected = new Set(categories);
  const prisma = deps.prisma ?? getPrisma();
  const deleteB2Fn = deps.deleteB2 ?? deleteB2Object;

  const b2Keys = await collectB2KeysBeforeDelete(prisma, selected);
  const deleted: CategoryDeletionCounts = {};

  const { tasksUnlinked, habitsUnlinked, personaReseeded } =
    await prisma.$transaction(
      async (tx) =>
        runCategoryDeletes(tx as TransactionClient, selected, deleted),
      { timeout: 30_000 },
    );

  let b2Deleted = 0;
  let b2Failed = 0;
  if (b2Keys.length > 0) {
    const results = await Promise.allSettled(
      b2Keys.map((key) => deleteB2Fn(key)),
    );
    for (const r of results) {
      if (r.status === "fulfilled" && r.value.deleted) {
        b2Deleted += 1;
      } else {
        b2Failed += 1;
      }
    }
  }

  const redisKeys = buildRedisKeysForCategories(selected);
  const redisDel =
    deps.redisDel ??
    (async (keys: string[]) => {
      if (keys.length === 0) return;
      const redis = await getUpstashRedisClient().catch(() => null);
      if (!redis) return;
      await redis.del(...keys).catch(() => {});
    });
  await redisDel(redisKeys);

  let resumePathRevalidated = false;
  if (selected.has("resumes")) {
    if (deps.revalidatePath) {
      deps.revalidatePath("/");
      resumePathRevalidated = true;
    } else {
      const { revalidatePath } = await import("next/cache");
      revalidatePath("/");
      resumePathRevalidated = true;
    }
  }

  return {
    ok: true,
    categories: [...selected],
    deleted,
    tasksUnlinked,
    habitsUnlinked,
    personaReseeded,
    b2Deleted,
    b2Failed,
    redisKeysDeleted: redisKeys,
    resumePathRevalidated,
  };
}
