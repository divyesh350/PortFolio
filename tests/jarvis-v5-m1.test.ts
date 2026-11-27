import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveActiveAdminNavHref } from "../src/components/admin/admin-nav";
import { executeCronDispatcher } from "../src/server/jarvis/briefing-dispatcher";
import {
  computeResumePortfolioDiff,
  syncResumeToPortfolio,
  type ResumeExtractPayload,
} from "../src/server/jarvis/resume/resume-service";
import { JARVIS_TOOLS } from "../src/server/jarvis/tool-definitions";

describe("JARVIS v5 Milestone 1 — Resume Auto-Sync & Scheduled Jobs Hub", () => {
  it("computes safe portfolio diff without clobbering existing liveUrl or repoUrl when PDF omits them", async () => {
    const parsed: ResumeExtractPayload = {
      summary:
        "Staff AI & Full-Stack Engineer architecting production Next.js + LangGraph systems.",
      skills: [
        { name: "Next.js", category: "Frontend & Mobile" },
        { name: "LangGraph", category: "AI Engineering" },
      ],
      experience: [
        {
          company: "Acme AI",
          role: "Senior AI Engineer",
          startDate: "Jan 2025",
          endDate: "Present",
          location: "Remote",
          highlights: ["Built autonomous multi-agent workflows"],
        },
      ],
      projects: [
        {
          title: "JARVIS OS",
          tagline: "Autonomous Personal AI Operator",
          description:
            "Updated description with new metrics across Telegram and Web.",
          techStack: ["Next.js", "LangGraph", "PostgreSQL"],
          liveUrl: null,
          repoUrl: null,
        },
        {
          title: "Career Scout Runner",
          tagline: "Local Stagehand Applicant",
          description: "Zero-agg direct ATS automation pipeline.",
          techStack: ["Stagehand", "TypeScript"],
          liveUrl: null,
          repoUrl: "https://github.com/divyesh/career-scout",
        },
      ],
    };

    const diff = await computeResumePortfolioDiff(parsed, {
      projects: [
        {
          id: "proj-1",
          slug: "jarvis-os",
          title: "JARVIS OS",
          summary: "Old summary.",
          techStack: ["Next.js", "PostgreSQL"],
          liveUrl: "https://divyesh.dev/jarvis",
          repoUrl: "https://github.com/divyesh/jarvis-private",
        },
      ],
      experiences: [
        {
          id: "exp-1",
          company: "Acme AI",
          role: "Senior AI Engineer",
          period: "Jan 2025 – Present",
          location: "Remote",
          isCurrent: true,
          highlights: ["Built autonomous multi-agent workflows"],
        },
      ],
      skillGroups: [
        {
          id: "sg-1",
          title: "AI Engineering",
          items: ["OpenAI SDK"],
        },
      ],
    });

    const jarvisProj = diff.projects.find((p) => p.title === "JARVIS OS");
    const newProj = diff.projects.find(
      (p) => p.title === "Career Scout Runner",
    );
    assert.equal(jarvisProj?.status, "updated");
    assert.equal(jarvisProj?.existingLiveUrl, "https://divyesh.dev/jarvis");
    assert.equal(jarvisProj?.proposedLiveUrl, null);
    assert.equal(newProj?.status, "new");

    assert.equal(diff.experience[0]?.status, "unchanged");

    const aiGroup = diff.skills.find((s) => s.category === "AI Engineering");
    assert.equal(aiGroup?.status, "updated");
    assert.deepEqual(aiGroup?.proposedItems, ["OpenAI SDK", "LangGraph"]);
  });

  it("syncs selected resume diff inside prisma.$transaction while preserving liveUrl/repoUrl", async () => {
    const updatedProjectPayloads: Array<Record<string, unknown>> = [];
    const createdProjectPayloads: Array<Record<string, unknown>> = [];
    let activatedId = "";

    const mockPrisma = {
      resumeDocument: {
        findUnique: async () => ({
          id: "res-v2",
          version: 2,
          fileName: "Resume-v2.pdf",
          summaryText: "Updated summary text.",
          parsedJson: {
            summary:
              "Experienced Full-Stack & AI engineer shipping resilient platforms.",
            skills: [{ name: "Stagehand", category: "AI Engineering" }],
            experience: [],
            projects: [
              {
                title: "JARVIS OS",
                tagline: "Autonomous Operator",
                description: "Rebuilt orchestrator summary.",
                techStack: ["Next.js", "LangGraph"],
                liveUrl: null,
                repoUrl: null,
              },
            ],
          },
          isActive: false,
        }),
      },
      project: {
        findMany: async () => [
          {
            id: "proj-1",
            slug: "jarvis-os",
            title: "JARVIS OS",
            summary: "Old summary",
            techStack: ["Next.js"],
            liveUrl: "https://preserved-live.example.com",
            repoUrl: "https://github.com/preserved/repo",
          },
        ],
      },
      experience: { findMany: async () => [] },
      skillGroup: { findMany: async () => [] },
      $transaction: async (
        fn: (tx: Record<string, unknown>) => Promise<unknown>,
      ) => {
        const tx = {
          resumeDocument: {
            updateMany: async () => ({ count: 1 }),
            update: async ({
              where,
              data,
            }: {
              where: { id: string };
              data: Record<string, unknown>;
            }) => {
              activatedId = where.id;
              return {
                id: where.id,
                version: 2,
                fileName: "Resume-v2.pdf",
                summaryText: "Updated summary text.",
                isActive: Boolean(data.isActive),
              };
            },
          },
          project: {
            aggregate: async () => ({ _max: { sortOrder: 2 } }),
            update: async ({ data }: { data: Record<string, unknown> }) => {
              updatedProjectPayloads.push(data);
              return data;
            },
            findUnique: async () => null,
            create: async ({ data }: { data: Record<string, unknown> }) => {
              createdProjectPayloads.push(data);
              return data;
            },
          },
          experience: {
            aggregate: async () => ({ _max: { sortOrder: 0 } }),
            create: async ({ data }: { data: unknown }) => data,
            update: async ({ data }: { data: unknown }) => data,
          },
          skillGroup: {
            aggregate: async () => ({ _max: { sortOrder: 0 } }),
            create: async ({ data }: { data: unknown }) => data,
            update: async ({ data }: { data: unknown }) => data,
          },
        };
        return fn(tx);
      },
    };

    const result = await syncResumeToPortfolio(
      "res-v2",
      {
        projectKeys: ["proj:0:jarvis-os"],
        experienceKeys: [],
        skillGroupKeys: ["skill:0:ai-engineering"],
        activatePdf: true,
      },
      { prismaOverride: mockPrisma },
    );

    assert.equal(activatedId, "res-v2");
    assert.equal(result.syncedCounts.projects, 1);
    assert.equal(result.syncedCounts.skills, 1);
    assert.equal(updatedProjectPayloads.length, 1);
    assert.equal(createdProjectPayloads.length, 0);
    // Crucial check: liveUrl & repoUrl were NOT wiped with null!
    assert.equal("liveUrl" in updatedProjectPayloads[0]!, false);
    assert.equal("repoUrl" in updatedProjectPayloads[0]!, false);
  });

  it("skips paused schedule windows & reminders and logs status='skipped' to CronRunLog", async () => {
    const recordedLogs: Array<{ jobKey: string; status: string }> = [];
    const sentMessages: string[] = [];

    const mockPrisma = {
      jarvisProfile: {
        findUnique: async () => ({
          id: "default",
          telegramChatId: "123456789",
          timezone: "Asia/Kolkata",
        }),
      },
      scheduleWindow: {
        update: async () => ({}),
      },
      briefingDispatch: {
        findUnique: async () => null,
        create: async () => ({}),
      },
      jarvisTask: {
        findMany: async () => [],
      },
      habitDefinition: {
        findMany: async () => [],
      },
      reminder: {
        findMany: async () => [
          {
            id: "rem-paused",
            title: "Paused reminder",
            message: "Do not fire",
            dueAt: new Date("2026-11-27T08:00:00.000Z"),
            recurrence: "once",
            source: "admin",
            isCompleted: false,
            isPaused: true,
            rationale: "Temporarily muted",
            lastDispatchedAt: null,
            completedAt: null,
            createdAt: new Date("2026-11-26T08:00:00.000Z"),
            updatedAt: new Date("2026-11-26T08:00:00.000Z"),
          },
        ],
        update: async () => ({}),
      },
      cronRunLog: {
        create: async ({
          data,
        }: {
          data: { jobKey: string; status: string };
        }) => {
          recordedLogs.push({ jobKey: data.jobKey, status: data.status });
          return { id: `log-${recordedLogs.length}`, ...data };
        },
      },
      jarvisSettings: {
        findUnique: async () => ({
          id: "default",
          systemJobStates: {
            memoryCompactorPaused: false,
            jobScoutPaused: false,
            proactiveNudgesPaused: true,
          },
        }),
      },
    };

    const res = await executeCronDispatcher({
      now: new Date("2026-11-27T08:00:00.000Z"), // 13:30 IST Friday
      prisma: mockPrisma as unknown as NonNullable<
        Parameters<typeof executeCronDispatcher>[0]
      >["prisma"],
      scheduleWindows: [
        {
          id: "win-paused",
          name: "Evening Gym",
          kind: "custom",
          weekdays: ["fri"],
          startTime: "13:30",
          endTime: "14:00",
          voiceBriefing: false,
          isActive: true,
          isPaused: true,
          rationale: "Traveling this week",
          lastRunAt: null,
          lastRunStatus: null,
          createdAt: new Date("2026-11-26T00:00:00.000Z"),
          updatedAt: new Date("2026-11-26T00:00:00.000Z"),
        },
      ],
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        sentMessages.push(String(init?.body ?? ""));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });

    assert.equal(res.briefingsDispatched.length, 0);
    assert.equal(res.remindersProcessed, 0);
    assert.equal(res.nudgesDispatched, 0);
    assert.equal(sentMessages.length, 0);

    assert.ok(
      recordedLogs.some(
        (l) => l.jobKey === "window:win-paused" && l.status === "skipped",
      ),
    );
    assert.ok(
      recordedLogs.some(
        (l) => l.jobKey === "reminder:rem-paused" && l.status === "skipped",
      ),
    );
    assert.ok(
      recordedLogs.some(
        (l) => l.jobKey === "system:proactive_nudges" && l.status === "skipped",
      ),
    );
  });

  it("enforces rationale parameter on setScheduleWindow and createReminder tool definitions", () => {
    const winTool = JARVIS_TOOLS.find(
      (t) => t.function.name === "setScheduleWindow",
    );
    const remTool = JARVIS_TOOLS.find(
      (t) => t.function.name === "createReminder",
    );

    const winReq = winTool?.function.parameters.required as
      string[] | undefined;
    const remReq = remTool?.function.parameters.required as
      string[] | undefined;
    assert.ok(winReq?.includes("rationale"));
    assert.ok(remReq?.includes("rationale"));
  });

  it("marks /admin/resume and /admin/schedules active properly in AdminNav", () => {
    assert.equal(resolveActiveAdminNavHref("/admin/resume"), "/admin/resume");
    assert.equal(
      resolveActiveAdminNavHref("/admin/schedules"),
      "/admin/schedules",
    );
    assert.equal(
      resolveActiveAdminNavHref("/admin/projects"),
      "/admin/projects",
    );
  });
});
