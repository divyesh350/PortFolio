/**
 * @file NeuralCoreToday.tsx
 * @description Full-viewport Neural Core Today screen (`/admin`) bound to live
 *              `CommandCenterSnapshot`, `/api/admin/state/summary`, `/api/admin/usage/overview`,
 *              `useJobOrbStream`, and `/api/jarvis/chat` + skill SSE streams.
 *
 * @responsibilities
 * - Coordinate left rail (clocks, agenda, pulse, routines), center 3D brain &
 *   artifact ring, right rail (region inspector, skills, trace, inbox), and bottom dock.
 * - Stream `POST /api/jarvis/chat` and `POST /api/jarvis/skills/:slug/run` SSE events
 *   into the shared glass-box trace, region highlights, and reply strip.
 * - Refresh live `StateSummaryPayload` on `mutated_domains` or `ADMIN_DOMAINS_UPDATED_EVENT`.
 * - Preserve `/` dock focus and `n` (`NewTaskSheet`) hotkeys.
 *
 * @author Divyesh
 * @created 2026-12-14
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { MotionConfig } from "framer-motion";
import { ArtifactViewerModal } from "@/components/admin/command-center/ArtifactViewerModal";
import type {
  ArtifactCard,
  CommandCenterProps,
} from "@/components/admin/command-center/types";
import { ADMIN_DOMAINS_UPDATED_EVENT } from "@/components/admin/notifications/notification-center";
import { NewTaskSheet } from "@/components/admin/today/NewTaskSheet";
import { useJobOrbStream } from "@/hooks/use-job-orb-stream";
import { ADMIN_FOCUS_COMMAND_EVENT, ADMIN_NEW_TASK_EVENT } from "@/lib/hotkeys";
import type { StateSummaryPayload } from "@/server/jarvis/state-query-service";
import { LeftRail, type HottestQuota } from "./LeftRail";
import { PromptDock } from "./PromptDock";
import {
  mapAgentToRegion,
  mapSseEventToRegion,
  type BrainRegionId,
} from "./region-map";
import { RightRail, type InboxTriageItem, type TraceRow } from "./RightRail";

const NeuralBrainCanvas = dynamic(
  () => import("./NeuralBrainCanvas").then((m) => m.NeuralBrainCanvas),
  {
    ssr: false,
    loading: () => (
      <div className="flex size-full min-h-72 items-center justify-center font-mono text-3xs text-ink-soft uppercase">
        Initializing Neural Core…
      </div>
    ),
  },
);

interface UsageOverviewResponse {
  modelQuotas?: Array<{
    model?: string;
    utilization?: {
      tpmPct?: number;
      rpdPct?: number;
      rpmPct?: number;
      tpdPct?: number;
    };
  }>;
}

function parseSseFrames(
  buffer: string,
  onEvent: (eventType: string, data: Record<string, unknown>) => void,
): string {
  const blocks = buffer.split("\n\n");
  const remainder = blocks.pop() ?? "";
  for (const block of blocks) {
    if (!block.trim()) continue;
    let eventType = "message";
    const dataParts: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) {
        eventType = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataParts.push(line.slice(5).trim());
      }
    }
    if (dataParts.length === 0) continue;
    try {
      const parsed = JSON.parse(dataParts.join("\n")) as Record<
        string,
        unknown
      >;
      onEvent(eventType, parsed);
    } catch {
      /* ignore malformed SSE frame */
    }
  }
  return remainder;
}

export function NeuralCoreToday({ initial }: CommandCenterProps) {
  const [pulse, setPulse] = useState<StateSummaryPayload | undefined>(
    initial.todayPulse,
  );
  const [hottestQuota, setHottestQuota] = useState<HottestQuota | null>(null);
  const [selectedRegion, setSelectedRegion] = useState<BrainRegionId>("router");
  const [firingRegions, setFiringRegions] = useState<
    Partial<Record<BrainRegionId, number>>
  >({});
  const [selectedArtifact, setSelectedArtifact] = useState<ArtifactCard | null>(
    null,
  );
  const [newTaskOpen, setNewTaskOpen] = useState(false);

  const [prompt, setPrompt] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [statusText, setStatusText] = useState("Idle");
  const [replyText, setReplyText] = useState("");
  const [replyThreadId, setReplyThreadId] = useState<string | null>(null);
  const [traceRows, setTraceRows] = useState<TraceRow[]>([]);
  const [runningSkillSlug, setRunningSkillSlug] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const orbJobs = useJobOrbStream(true);

  const fireRegion = useCallback((region: BrainRegionId | null) => {
    if (!region) return;
    setFiringRegions((prev) => ({ ...prev, [region]: Date.now() }));
  }, []);

  const refreshPulse = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/state/summary", {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as StateSummaryPayload;
      setPulse(data);
    } catch {
      /* keep current snapshot on transient error */
    }
  }, []);

  const handleMutatedDomains = useCallback(
    (domains: string[]) => {
      void refreshPulse();
      window.dispatchEvent(
        new CustomEvent(ADMIN_DOMAINS_UPDATED_EVENT, {
          detail: { domains },
        }),
      );
    },
    [refreshPulse],
  );

  // Load today's hottest model quota utilization (omit bar on failure)
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/admin/usage/overview?range=today", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: UsageOverviewResponse | null) => {
        if (cancelled || !data?.modelQuotas?.length) return;
        let top: HottestQuota | null = null;
        for (const q of data.modelQuotas) {
          const u = q.utilization;
          if (!u) continue;
          const pct = Math.max(
            u.tpmPct ?? 0,
            u.rpdPct ?? 0,
            u.rpmPct ?? 0,
            u.tpdPct ?? 0,
          );
          if (!top || pct > top.pct) {
            top = { model: q.model ?? "model", pct };
          }
        }
        if (top) setHottestQuota(top);
      })
      .catch(() => {
        /* omit quota bar if usage endpoint fails */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Listen to global `/` focus, `n` new task, and domain update events
  useEffect(() => {
    const onFocus = () => inputRef.current?.focus();
    const onNewTask = () => setNewTaskOpen(true);
    const onDomainsUpdated = () => {
      void refreshPulse();
    };
    window.addEventListener(ADMIN_FOCUS_COMMAND_EVENT, onFocus);
    window.addEventListener(ADMIN_NEW_TASK_EVENT, onNewTask);
    window.addEventListener(ADMIN_DOMAINS_UPDATED_EVENT, onDomainsUpdated);
    return () => {
      window.removeEventListener(ADMIN_FOCUS_COMMAND_EVENT, onFocus);
      window.removeEventListener(ADMIN_NEW_TASK_EVENT, onNewTask);
      window.removeEventListener(ADMIN_DOMAINS_UPDATED_EVENT, onDomainsUpdated);
    };
  }, [refreshPulse]);

  const appendTrace = useCallback((row: TraceRow) => {
    setTraceRows((prev) => [...prev.slice(-39), row]);
  }, []);

  const handleChatSubmit = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean || streaming) return;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setPrompt("");
      setStreaming(true);
      setStatusText("Routing...");
      setReplyText("");
      setReplyThreadId(null);
      setTraceRows([]);
      fireRegion("router");

      let streamedReply = "";

      try {
        const res = await fetch("/api/jarvis/chat", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: clean }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          const payload = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(payload?.error || "Chat request failed.");
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        const onEvent = (eventType: string, data: Record<string, unknown>) => {
          const region = mapSseEventToRegion(eventType, data);
          fireRegion(region);

          if (eventType === "step_start") {
            const title =
              typeof data.title === "string" ? data.title : "Processing...";
            setStatusText(title);
            appendTrace({
              id: `step-${Date.now()}-${Math.random()}`,
              label: title,
              detail: typeof data.detail === "string" ? data.detail : undefined,
              region,
              status: "running",
              isApproval: /approval|proposal/i.test(title),
            });
            return;
          }

          if (eventType === "plan_created") {
            const count = Array.isArray(data.tasks) ? data.tasks.length : 1;
            const title =
              data.entry === "state_query"
                ? "Querying state..."
                : count > 1
                  ? `Running ${count} specialists...`
                  : "Planning...";
            setStatusText(title);
            appendTrace({
              id: `plan-${Date.now()}`,
              label: title,
              region: "planner",
              status: "ok",
            });
            return;
          }

          if (eventType === "agent_start" && typeof data.agent === "string") {
            const name = data.agent.replace(/Agent$/, "");
            setStatusText(`${name}...`);
            appendTrace({
              id: `agent-start-${data.agent}-${Date.now()}`,
              label: `Agent · ${name}`,
              region: mapAgentToRegion(data.agent) ?? "router",
              status: "running",
            });
            return;
          }

          if (eventType === "agent_done" && typeof data.agent === "string") {
            const name = data.agent.replace(/Agent$/, "");
            appendTrace({
              id: `agent-done-${data.agent}-${Date.now()}`,
              label: `Done · ${name}`,
              region: mapAgentToRegion(data.agent) ?? "router",
              status: "ok",
            });
            return;
          }

          if (eventType === "rag_retrieved") {
            appendTrace({
              id: `rag-${Date.now()}`,
              label: "RAG retrieved",
              detail:
                typeof data.count === "number"
                  ? `${data.count} matches`
                  : undefined,
              region: "rag",
              status: "ok",
            });
            return;
          }

          if (eventType === "tool_start" && typeof data.name === "string") {
            setStatusText(`Running ${data.name}...`);
            appendTrace({
              id: `tool-${data.name}-${Date.now()}`,
              label: `Tool · ${data.name}`,
              region: mapAgentToRegion(data.name) ?? "tools",
              status: "running",
              isApproval: /approval|proposal|gmail\.send/i.test(data.name),
            });
            return;
          }

          if (eventType === "token" && typeof data.delta === "string") {
            streamedReply += data.delta;
            setReplyText(streamedReply);
            setStatusText("Speaking");
            return;
          }

          if (eventType === "mutated_domains") {
            const domains = Array.isArray(data.domains)
              ? data.domains.filter((d): d is string => typeof d === "string")
              : [];
            handleMutatedDomains(domains);
            return;
          }

          if (eventType === "done") {
            const finalReply =
              typeof data.reply === "string" && data.reply.trim()
                ? data.reply
                : streamedReply;
            setReplyText(finalReply);
            if (typeof data.threadId === "string") {
              setReplyThreadId(data.threadId);
            }
            setTraceRows((prev) =>
              prev.map((r) =>
                r.status === "running" ? { ...r, status: "ok" } : r,
              ),
            );
            appendTrace({
              id: `done-${Date.now()}`,
              label: "Completed",
              region: "synth",
              status: "ok",
              isApproval: /approval|pending proposal/i.test(finalReply),
            });
            setStatusText("Idle");
            return;
          }

          if (eventType === "error") {
            const msg =
              typeof data.error === "string"
                ? data.error
                : typeof data.message === "string"
                  ? data.message
                  : "Stream error";
            appendTrace({
              id: `err-${Date.now()}`,
              label: "Error",
              detail: msg,
              region: "router",
              status: "error",
            });
            setStatusText("Idle");
          }
        };

        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          buffer = parseSseFrames(buffer, onEvent);
        }
        if (buffer.trim()) {
          parseSseFrames(`${buffer}\n\n`, onEvent);
        }
      } catch (err) {
        if ((err as { name?: string })?.name !== "AbortError") {
          const msg =
            err instanceof Error ? err.message : "Could not reach JARVIS.";
          appendTrace({
            id: `catch-${Date.now()}`,
            label: "Request failed",
            detail: msg,
            region: "router",
            status: "error",
          });
        }
      } finally {
        setStreaming(false);
        setStatusText("Idle");
      }
    },
    [appendTrace, fireRegion, handleMutatedDomains, streaming],
  );

  const handleRunSkill = useCallback(
    async (slug: string, effort = "medium") => {
      if (runningSkillSlug) return;
      setRunningSkillSlug(slug);
      setStatusText(`Running /${slug}...`);
      fireRegion("tools");
      appendTrace({
        id: `skill-start-${slug}-${Date.now()}`,
        label: `Skill · /${slug}`,
        region: "tools",
        status: "running",
      });

      try {
        const res = await fetch(`/api/jarvis/skills/${slug}/run`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ effortLevel: effort }),
        });

        if (!res.ok || !res.body) {
          const err = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          appendTrace({
            id: `skill-err-${slug}-${Date.now()}`,
            label: `Skill /${slug} failed`,
            detail: err.error ?? "Run failed",
            region: "tools",
            status: "error",
          });
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        const onEvent = (eventType: string, data: Record<string, unknown>) => {
          fireRegion("tools");
          if (typeof data.title === "string") {
            setStatusText(data.title);
            appendTrace({
              id: `skill-step-${Date.now()}-${Math.random()}`,
              label: data.title,
              region: "tools",
              status: eventType === "done" ? "ok" : "running",
            });
          }
          if (eventType === "done") {
            setTraceRows((prev) =>
              prev.map((r) =>
                r.status === "running" ? { ...r, status: "ok" } : r,
              ),
            );
            void refreshPulse();
          }
          if (eventType === "error_diagnostic" || eventType === "error") {
            appendTrace({
              id: `skill-diag-${Date.now()}`,
              label: `Skill /${slug} error`,
              detail:
                typeof data.error === "string" ? data.error : "Run failed",
              region: "tools",
              status: "error",
            });
          }
        };

        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          buffer = parseSseFrames(buffer, onEvent);
        }
      } finally {
        setRunningSkillSlug(null);
        setStatusText("Idle");
      }
    },
    [appendTrace, fireRegion, refreshPulse, runningSkillSlug],
  );

  const zones = initial.dashboardTimezones ?? [
    "Asia/Kolkata",
    "UTC",
    "America/Los_Angeles",
  ];
  const agenda = initial.calendarAgenda ?? [];
  const skills = initial.skills ?? [];
  const inboxItems = (initial.inboxTriage ?? []) as InboxTriageItem[];

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-full min-h-0 flex-col bg-bg text-ink">
        {/* Main 3-column Neural Core workspace */}
        <div className="flex min-h-0 flex-1 flex-col min-[821px]:flex-row">
          <LeftRail
            zones={zones}
            agenda={agenda}
            pulse={pulse}
            hottestQuota={hottestQuota}
            routines={initial.routines}
            onMutatedDomains={handleMutatedDomains}
            onRunSkill={(slug, effort) => void handleRunSkill(slug, effort)}
          />

          {/* Center Brain & Artifact Ring */}
          <main className="relative min-h-0 flex-1 overflow-hidden">
            <NeuralBrainCanvas
              selectedRegion={selectedRegion}
              firingRegions={firingRegions}
              activeJobsCount={orbJobs.length}
              artifacts={initial.artifacts}
              onSelectRegion={setSelectedRegion}
              onSelectArtifact={setSelectedArtifact}
            />
          </main>

          <RightRail
            selectedRegion={selectedRegion}
            pulse={pulse}
            orbJobs={orbJobs}
            skills={skills}
            traceRows={traceRows}
            runningSkillSlug={runningSkillSlug}
            inboxItems={inboxItems}
            onRunSkill={(slug, effort) => void handleRunSkill(slug, effort)}
          />
        </div>

        {/* Bottom Prompt Dock */}
        <PromptDock
          inputRef={inputRef}
          prompt={prompt}
          onPromptChange={setPrompt}
          onSubmitPrompt={(t) => void handleChatSubmit(t)}
          onOpenNewTask={() => setNewTaskOpen(true)}
          statusText={statusText}
          streaming={streaming}
          replyText={replyText}
          replyThreadId={replyThreadId}
          pulse={pulse}
          routines={initial.routines}
        />

        <ArtifactViewerModal
          artifact={selectedArtifact}
          onClose={() => setSelectedArtifact(null)}
        />

        <NewTaskSheet open={newTaskOpen} onOpenChange={setNewTaskOpen} />
      </div>
    </MotionConfig>
  );
}
