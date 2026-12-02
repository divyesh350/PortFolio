/**
 * @file command-chat.tsx
 * @description Streaming SSE command-deck chat panel for JARVIS Center.
 *              Streams assistant tokens and live tool latency pills via /api/jarvis/chat,
 *              renders pending proposals inline as amber-bordered Approve/Skip cards,
 *              hosts the `<lg` MobileTelemetryStrip above the composer, and anchors the
 *              Live Call drawer trigger without unmounting desktop telemetry cards.
 *
 * @responsibilities
 * - Consume /api/jarvis/chat SSE events (`token`, `tool_start`, `tool_done`, `mutated_domains`, `done`).
 * - Flip live tool pills from running state to checkmark/error + millisecond latency.
 * - Render in-transcript pending proposal cards reusing approveProposalAction / rejectProposalAction.
 * - Render MobileTelemetryStrip above composer on narrow viewports and LiveCallDrawer top-layer modal.
 * - Synchronize finance, tasks, habits, goals/schedules, and pending proposals cleanly.
 *
 * @dependencies
 * - src/components/ui/card.tsx
 * - src/components/ui/button.tsx
 * - src/components/ui/textarea.tsx
 * - src/components/ui/badge.tsx
 * - src/components/admin/jarvis/live-call-drawer.tsx
 * - src/components/admin/jarvis/mobile-telemetry-strip.tsx
 * - src/server/actions/jarvis.actions.ts
 * - src/server/actions/jarvis-phase2.actions.ts
 *
 * @usedBy
 * - src/components/admin/jarvis/command-center.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import {
  AlertTriangle,
  BellRing,
  Check,
  Clock,
  ExternalLink,
  Loader2,
  PhoneCall,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import type { VoiceTurnCompletedPayload } from "@/hooks/use-live-voice-call";
import { clearTestChatAction } from "@/server/actions/jarvis.actions";
import {
  approveProposalAction,
  dismissWebReminderNoticeAction,
  getFinanceAndPipelineDataAction,
  getPendingProposalsAction,
  getProfileSnapshotAction,
  getTodayHabitsAction,
  getTodayTasksSummaryAction,
  getWebReminderNoticesAction,
  rejectProposalAction,
} from "@/server/actions/jarvis-phase2.actions";
import type { ChatMessageRecord } from "@/server/jarvis/chat-service";
import type { FinanceSummaryData } from "@/server/jarvis/finance-repository";
import type { HabitItemStatus } from "@/server/jarvis/habit-repository";
import type {
  LifeGoalRecord,
  ScheduleWindowRecord,
} from "@/server/jarvis/profile-repository";
import type {
  JarvisProposalRecord,
  MutatedDomain,
} from "@/server/jarvis/proposal-repository";
import type { TaskRecord } from "@/server/jarvis/task-repository";
import type { WebReminderNotice } from "@/server/jarvis/web-reminder-inbox";
import {
  sanitizeActionChips,
  type ActionChip,
} from "@/server/jarvis/formatters/outbound-formatter";
import type {
  RouteTrace,
  SpecialistAgentName,
} from "@/server/jarvis/graph/state";
import type { ThinkingLevel } from "@/server/jarvis/router/gemini-hydrogen";
import {
  ADMIN_DOMAINS_UPDATED_EVENT,
  ADMIN_NOTIFICATIONS_UPDATED_EVENT,
} from "@/components/admin/notifications/notification-center";
import {
  formatIstDateTimeShort,
  formatIstTime,
  formatProposalExpiryHint,
} from "@/lib/ist-format";
import { useMountedNowMs } from "@/hooks/use-mounted-now-ms";
import { LiveCallStage } from "./live-call-drawer";
import { MessageFeedbackControls } from "./message-feedback-controls";
import {
  TodaySnapshot,
  type TodaySnapshotGoal,
  type TodaySnapshotTask,
} from "./today-snapshot";
import { AssistantMarkdown } from "./assistant-markdown";
import {
  LiveStreamingRouteBadges,
  type LiveStreamingRouteState,
  RouteTraceBadges,
} from "./route-trace-pills";

interface LiveToolPill {
  id: string;
  name: string;
  status: "running" | "done" | "error";
  latencyMs?: number;
}

interface CommandChatProps {
  initialMessages: ChatMessageRecord[];
  initialWebReminders?: WebReminderNotice[];
  proposals: JarvisProposalRecord[];
  finance: FinanceSummaryData;
  habits: HabitItemStatus[];
  tasks: TaskRecord[];
  lifeOsGoals?: TodaySnapshotGoal[];
  workspaceOpenTasks?: TodaySnapshotTask[];
  onHabitsUpdated?: (habits: HabitItemStatus[]) => void;
  onTasksUpdated?: (tasks: TaskRecord[]) => void;
  onWorkspaceTasksUpdated?: (tasks: TodaySnapshotTask[]) => void;
  onFinanceUpdated?: (finance: FinanceSummaryData) => void;
  onProposalsUpdated?: (proposals: JarvisProposalRecord[]) => void;
  onProfileUpdated?: (
    goals: LifeGoalRecord[],
    scheduleWindows: ScheduleWindowRecord[],
  ) => void;
}

export function CommandChat({
  initialMessages,
  initialWebReminders = [],
  proposals,
  finance: _finance,
  habits,
  tasks: _tasks,
  lifeOsGoals = [],
  workspaceOpenTasks = [],
  onHabitsUpdated,
  onTasksUpdated,
  onWorkspaceTasksUpdated,
  onFinanceUpdated,
  onProposalsUpdated,
  onProfileUpdated,
}: CommandChatProps) {
  const [messages, setMessages] =
    useState<ChatMessageRecord[]>(initialMessages);
  const [webReminders, setWebReminders] =
    useState<WebReminderNotice[]>(initialWebReminders);
  const [inputText, setInputText] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingReply, setStreamingReply] = useState("");
  const [activePills, setActivePills] = useState<LiveToolPill[]>([]);
  const [streamingRoute, setStreamingRoute] =
    useState<LiveStreamingRouteState | null>(null);
  const [pillsByMessageId, setPillsByMessageId] = useState<
    Record<string, LiveToolPill[]>
  >({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [proposalFeedback, setProposalFeedback] = useState<{
    tone: "emerald" | "danger";
    text: string;
  } | null>(null);
  const [resolvingProposalId, setResolvingProposalId] = useState<string | null>(
    null,
  );
  const [quickActionState, setQuickActionState] = useState<
    Record<
      string,
      {
        loading?: boolean;
        settled?: ActionChip;
        statusLabel?: string;
        error?: string;
      }
    >
  >({});
  const [isLiveCallOpen, setIsLiveCallOpen] = useState(false);
  const mountedNowMs = useMountedNowMs();

  const [isProposalPending, startProposalTransition] = useTransition();
  const [isClearing, startClearing] = useTransition();
  const [, startReminderTransition] = useTransition();

  const chatContainerRef = useRef<HTMLDivElement>(null);
  const abortStreamRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    const el = chatContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, streamingReply, proposals.length, activePills.length]);

  useEffect(() => {
    return () => {
      abortStreamRef.current?.abort();
    };
  }, []);

  // Poll due web reminder notices every ~30s ONLY while tab is visible
  useEffect(() => {
    let cancelled = false;

    const refreshReminders = async () => {
      if (
        typeof document === "undefined" ||
        document.visibilityState !== "visible"
      ) {
        return;
      }
      try {
        const res = await getWebReminderNoticesAction();
        if (!cancelled && res.success && Array.isArray(res.notices)) {
          setWebReminders(res.notices);
        }
      } catch {
        // Non-fatal reminder poll failure
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void refreshReminders();
      }
    };

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshReminders();
      }
    }, 30_000);

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  const handleDismissReminder = (reminderId: string) => {
    setWebReminders((prev) => prev.filter((n) => n.id !== reminderId));
    startReminderTransition(async () => {
      const res = await dismissWebReminderNoticeAction(reminderId);
      if (res.success && Array.isArray(res.notices)) {
        setWebReminders(res.notices);
      }
      window.dispatchEvent(new CustomEvent(ADMIN_NOTIFICATIONS_UPDATED_EVENT));
    });
  };

  const syncDomains = (
    mutatedDomains: MutatedDomain[],
    returnedFinance?: FinanceSummaryData | null,
  ) => {
    if (mutatedDomains.length === 0 && !returnedFinance) return;

    if (mutatedDomains.includes("finance") || returnedFinance) {
      if (returnedFinance) {
        onFinanceUpdated?.(returnedFinance);
      } else {
        getFinanceAndPipelineDataAction()
          .then((financeRes) => {
            if (financeRes.success && financeRes.data) {
              onFinanceUpdated?.(financeRes.data.finance);
            }
          })
          .catch(() => {});
      }
    }

    const otherRefreshes: Promise<void>[] = [];
    if (mutatedDomains.includes("tasks")) {
      otherRefreshes.push(
        getTodayTasksSummaryAction().then((tasksRes) => {
          if (tasksRes.success && tasksRes.tasksSummary) {
            onTasksUpdated?.(tasksRes.tasksSummary.tasks);
            onWorkspaceTasksUpdated?.(
              tasksRes.tasksSummary.tasks
                .filter((t) => t.status !== "done" && t.status !== "completed")
                .map((t) => ({ id: t.id, title: t.title, projectTitle: null })),
            );
          }
        }),
      );
    }
    if (mutatedDomains.includes("habits")) {
      otherRefreshes.push(
        getTodayHabitsAction().then((habitsRes) => {
          if (habitsRes.success && habitsRes.habits) {
            onHabitsUpdated?.(habitsRes.habits);
          }
        }),
      );
    }
    if (mutatedDomains.includes("goals")) {
      otherRefreshes.push(
        getProfileSnapshotAction().then((profileRes) => {
          if (
            profileRes.success &&
            profileRes.goals &&
            profileRes.scheduleWindows
          ) {
            onProfileUpdated?.(profileRes.goals, profileRes.scheduleWindows);
          }
        }),
      );
    }
    if (mutatedDomains.includes("reminders")) {
      otherRefreshes.push(
        getWebReminderNoticesAction().then((remRes) => {
          if (remRes.success && Array.isArray(remRes.notices)) {
            setWebReminders(remRes.notices);
          }
        }),
      );
    }

    if (
      mutatedDomains.some(
        (d) => d === "reminders" || d === "tasks" || d === "habits",
      )
    ) {
      window.dispatchEvent(new CustomEvent(ADMIN_NOTIFICATIONS_UPDATED_EVENT));
    }

    if (mutatedDomains.length > 0) {
      window.dispatchEvent(
        new CustomEvent(ADMIN_DOMAINS_UPDATED_EVENT, {
          detail: { domains: mutatedDomains },
        }),
      );
    }

    if (otherRefreshes.length > 0) {
      Promise.all(otherRefreshes).catch(() => {});
    }
  };

  const handleQuickActionChipClick = async (
    messageId: string,
    chip: ActionChip,
  ) => {
    if (chip.kind === "gmail_open_draft") return;
    const slotKey = `${messageId}:${chip.id}`;
    setQuickActionState((prev) => ({
      ...prev,
      [slotKey]: { ...prev[slotKey], loading: true, error: undefined },
    }));

    let payload: Record<string, unknown>;
    if (chip.kind === "task_complete" || chip.kind === "task_not_done") {
      payload = { kind: chip.kind, taskId: chip.taskId };
    } else if (chip.kind === "habit_mark" || chip.kind === "habit_unmark") {
      payload = { kind: chip.kind, habitName: chip.habitName, date: chip.date };
    } else if (
      chip.kind === "proposal_approve" ||
      chip.kind === "proposal_reject"
    ) {
      payload = { kind: chip.kind, proposalId: chip.proposalId };
    } else {
      return;
    }

    try {
      const res = await fetch("/api/jarvis/actions/quick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        statusLabel?: string;
        mutatedDomains?: MutatedDomain[];
        nextChip?: ActionChip;
        error?: string;
      } | null;

      if (!res.ok || !json?.ok) {
        setQuickActionState((prev) => ({
          ...prev,
          [slotKey]: {
            ...prev[slotKey],
            loading: false,
            error: json?.error ?? "Action failed.",
          },
        }));
        return;
      }

      if (chip.kind === "task_complete") {
        onWorkspaceTasksUpdated?.(
          workspaceOpenTasks.filter((t) => t.id !== chip.taskId),
        );
      } else if (chip.kind === "habit_mark" || chip.kind === "habit_unmark") {
        onHabitsUpdated?.(
          habits.map((h) =>
            h.name.toLowerCase() === chip.habitName.toLowerCase()
              ? { ...h, completedToday: chip.completed }
              : h,
          ),
        );
      }

      setQuickActionState((prev) => ({
        ...prev,
        [slotKey]: {
          loading: false,
          settled: json.nextChip ?? chip,
          statusLabel: json.statusLabel ?? "Updated.",
        },
      }));

      if (
        Array.isArray(json.mutatedDomains) &&
        json.mutatedDomains.length > 0
      ) {
        syncDomains(json.mutatedDomains);
      }
    } catch (err) {
      setQuickActionState((prev) => ({
        ...prev,
        [slotKey]: {
          ...prev[slotKey],
          loading: false,
          error: err instanceof Error ? err.message : "Network error.",
        },
      }));
    }
  };

  useEffect(() => {
    const handleExternalDomains = (event: Event) => {
      const custom = event as CustomEvent<{ domains?: MutatedDomain[] }>;
      const domains = Array.isArray(custom.detail?.domains)
        ? custom.detail.domains
        : [];
      if (domains.length > 0) {
        syncDomains(domains);
      }
    };
    window.addEventListener(ADMIN_DOMAINS_UPDATED_EVENT, handleExternalDomains);
    return () => {
      window.removeEventListener(
        ADMIN_DOMAINS_UPDATED_EVENT,
        handleExternalDomains,
      );
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleVoiceTurnComplete = (payload: VoiceTurnCompletedPayload) => {
    const now = new Date();
    seqRef.current += 1;
    const seq = seqRef.current;

    setMessages((prev) => {
      const next = [...prev];
      if (payload.userTranscript) {
        next.push({
          id: `voice_u_${seq}`,
          role: "user",
          content: payload.userTranscript,
          createdAt: now,
        });
      }
      if (payload.assistantReply) {
        const exists = next.some((m) => m.id === payload.assistantMessageId);
        if (!exists) {
          next.push({
            id: payload.assistantMessageId,
            role: "assistant",
            content: payload.assistantReply,
            createdAt: now,
          });
        }
      }
      return next;
    });

    if (payload.proposalsChanged || payload.hasProposals) {
      getPendingProposalsAction()
        .then((res) => {
          if (res.success && res.proposals) {
            onProposalsUpdated?.(res.proposals);
          }
        })
        .catch(() => {});
    }

    syncDomains(payload.mutatedDomains);
  };

  const handleApproveProposal = (proposal: JarvisProposalRecord) => {
    setProposalFeedback(null);
    setResolvingProposalId(proposal.id);

    startProposalTransition(async () => {
      const res = await approveProposalAction(proposal.id);
      setResolvingProposalId(null);

      const mutated = res.mutatedDomains;
      if (res.proposals) {
        onProposalsUpdated?.(res.proposals);
      }
      if (res.tasksSummary) {
        onTasksUpdated?.(res.tasksSummary.tasks);
      }
      if (res.habits) {
        onHabitsUpdated?.(res.habits);
      }
      if (res.finance) {
        onFinanceUpdated?.(res.finance);
      }
      if (res.goals && res.scheduleWindows) {
        onProfileUpdated?.(res.goals, res.scheduleWindows);
      }
      if (mutated?.includes("reminders")) {
        getWebReminderNoticesAction()
          .then((remRes) => {
            if (remRes.success && Array.isArray(remRes.notices)) {
              setWebReminders(remRes.notices);
            }
          })
          .catch(() => {});
      }

      if (
        mutated?.some(
          (d) => d === "reminders" || d === "tasks" || d === "habits",
        )
      ) {
        window.dispatchEvent(
          new CustomEvent(ADMIN_NOTIFICATIONS_UPDATED_EVENT),
        );
      }

      if (res.success) {
        const confirmedText = res.message || `Approved: ${proposal.summary}`;
        setProposalFeedback({
          tone: "emerald",
          text: confirmedText,
        });
        seqRef.current += 1;
        setMessages((prev) => [
          ...prev,
          {
            id: `approval_${proposal.id}_${seqRef.current}`,
            role: "assistant",
            content: `✅ ${confirmedText}`,
            createdAt: new Date(),
          },
        ]);
      } else {
        setProposalFeedback({
          tone: "danger",
          text: res.error || res.message || "Could not approve proposal.",
        });
      }
    });
  };

  const handleSkipProposal = (proposal: JarvisProposalRecord) => {
    setProposalFeedback(null);
    setResolvingProposalId(proposal.id);

    startProposalTransition(async () => {
      const res = await rejectProposalAction(proposal.id);
      setResolvingProposalId(null);

      if (res.proposals) {
        onProposalsUpdated?.(res.proposals);
      }

      if (res.success) {
        setProposalFeedback({
          tone: "emerald",
          text: res.message || `Skipped: ${proposal.summary}`,
        });
      } else {
        setProposalFeedback({
          tone: "danger",
          text: res.error || res.message || "Could not skip proposal.",
        });
      }
    });
  };

  const submitMessage = async (rawQuery: string) => {
    const query = rawQuery.trim();
    if (!query || isStreaming) return;

    setInputText("");
    setErrorMessage(null);
    setProposalFeedback(null);
    setStreamingReply("");
    setActivePills([]);
    setStreamingRoute(null);
    setIsStreaming(true);

    seqRef.current += 1;
    const tempUserMsg: ChatMessageRecord = {
      id: `temp_u_${seqRef.current}`,
      role: "user",
      content: query,
      createdAt: new Date(),
    };
    setMessages((prev) => [...prev, tempUserMsg]);

    const controller = new AbortController();
    abortStreamRef.current = controller;

    let streamPillsSnapshot: LiveToolPill[] = [];

    try {
      const res = await fetch("/api/jarvis/chat", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: query }),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        const errPayload = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(
          errPayload?.error ||
            "Tool execution encountered an error. Check provider credentials.",
        );
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = "";
      let doneReceived = false;

      const processBlock = (block: string) => {
        const lines = block.split("\n");
        let eventType = "message";
        const dataLines: string[] = [];

        for (const line of lines) {
          if (line.startsWith("event:")) {
            eventType = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trim());
          }
        }

        if (dataLines.length === 0) return;

        let data: Record<string, unknown>;
        try {
          data = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
        } catch {
          return;
        }

        if (eventType === "plan_created") {
          const entry =
            data.entry === "pre_router_ops" ||
            data.entry === "pre_router_voice" ||
            data.entry === "planner"
              ? data.entry
              : "planner";
          const taskList = Array.isArray(data.tasks) ? data.tasks : [];
          setStreamingRoute({
            entry,
            planCount: taskList.length,
            agents: [],
          });
          return;
        }

        if (eventType === "agent_start" && typeof data.agent === "string") {
          const id =
            typeof data.id === "string"
              ? data.id
              : `${data.agent}_${Date.now()}`;
          const agent = data.agent as SpecialistAgentName;
          const provider =
            typeof data.provider === "string" ? data.provider : "groq";
          const model = typeof data.model === "string" ? data.model : "";
          const thinkingLevel =
            typeof data.thinkingLevel === "string"
              ? (data.thinkingLevel as ThinkingLevel)
              : undefined;
          setStreamingRoute((prev) => {
            const base: LiveStreamingRouteState = prev ?? {
              entry: "planner",
              planCount: 1,
              agents: [],
            };
            const exists = base.agents.some(
              (a) => a.id === id && a.agent === agent,
            );
            return {
              ...base,
              agents: exists
                ? base.agents
                : [
                    ...base.agents,
                    {
                      id,
                      agent,
                      provider,
                      model,
                      thinkingLevel,
                      status: "running",
                    },
                  ],
            };
          });
          return;
        }

        if (eventType === "agent_done" && typeof data.agent === "string") {
          const id = typeof data.id === "string" ? data.id : "";
          const agent = data.agent as SpecialistAgentName;
          const ok = data.ok !== false;
          const latencyMs =
            typeof data.latencyMs === "number" ? data.latencyMs : 0;
          const provider =
            typeof data.provider === "string" ? data.provider : "groq";
          const model = typeof data.model === "string" ? data.model : "";
          const thinkingLevel =
            typeof data.thinkingLevel === "string"
              ? (data.thinkingLevel as ThinkingLevel)
              : undefined;
          setStreamingRoute((prev) => {
            const base: LiveStreamingRouteState = prev ?? {
              entry: "planner",
              planCount: 1,
              agents: [],
            };
            let matched = false;
            const nextAgents = base.agents.map((a) => {
              if (
                !matched &&
                (a.id === id || a.agent === agent) &&
                a.status === "running"
              ) {
                matched = true;
                return {
                  ...a,
                  provider,
                  model,
                  thinkingLevel: thinkingLevel ?? a.thinkingLevel,
                  status: ok ? ("done" as const) : ("error" as const),
                  latencyMs,
                };
              }
              return a;
            });
            if (!matched) {
              nextAgents.push({
                id: id || `${agent}_${Date.now()}`,
                agent,
                provider,
                model,
                thinkingLevel,
                status: ok ? "done" : "error",
                latencyMs,
              });
            }
            return { ...base, agents: nextAgents };
          });
          return;
        }

        if (eventType === "rag_retrieved") {
          const chunkCount =
            typeof data.chunkCount === "number" ? data.chunkCount : 0;
          const compressedTokens =
            typeof data.compressedTokens === "number"
              ? data.compressedTokens
              : 0;
          const sqlLatencyMs =
            typeof data.sqlLatencyMs === "number" ? data.sqlLatencyMs : 0;
          setStreamingRoute((prev) => ({
            ...(prev ?? {
              entry: "planner",
              planCount: 1,
              agents: [],
            }),
            rag: { chunkCount, compressedTokens, sqlLatencyMs },
          }));
          return;
        }

        if (eventType === "token" && typeof data.delta === "string") {
          const delta = data.delta;
          setStreamingReply((prev) => prev + delta);
          return;
        }

        if (eventType === "tool_start" && typeof data.name === "string") {
          seqRef.current += 1;
          const nextPill: LiveToolPill = {
            id: `pill_${seqRef.current}`,
            name: data.name,
            status: "running",
          };
          streamPillsSnapshot = [...streamPillsSnapshot, nextPill];
          setActivePills(streamPillsSnapshot);
          return;
        }

        if (eventType === "tool_done" && typeof data.name === "string") {
          const latencyMs =
            typeof data.latencyMs === "number" ? data.latencyMs : 0;
          const ok = data.ok !== false;
          let updated = false;
          streamPillsSnapshot = streamPillsSnapshot.map((pill) => {
            if (
              !updated &&
              pill.name === data.name &&
              pill.status === "running"
            ) {
              updated = true;
              return {
                ...pill,
                status: ok ? "done" : "error",
                latencyMs,
              };
            }
            return pill;
          });
          if (!updated) {
            seqRef.current += 1;
            streamPillsSnapshot = [
              ...streamPillsSnapshot,
              {
                id: `pill_${seqRef.current}`,
                name: data.name,
                status: ok ? "done" : "error",
                latencyMs,
              },
            ];
          }
          setActivePills(streamPillsSnapshot);
          return;
        }

        if (eventType === "mutated_domains") {
          const domains = Array.isArray(data.domains)
            ? (data.domains as MutatedDomain[])
            : [];
          const financeSummary =
            (data.financeSummary as FinanceSummaryData | null | undefined) ??
            undefined;
          syncDomains(domains, financeSummary);
          return;
        }

        if (eventType === "done") {
          doneReceived = true;
          const reply = typeof data.reply === "string" ? data.reply : "";
          const assistantId =
            typeof data.assistantMessageId === "string"
              ? data.assistantMessageId
              : typeof data.messageId === "string"
                ? data.messageId
                : `assistant_${Date.now()}`;
          const pendingQ = data.pendingQuestion as {
            question?: string;
            options?: string[];
            topic?: string;
          } | null;
          const routeTrace =
            data.routeTrace &&
            typeof data.routeTrace === "object" &&
            (data.routeTrace as RouteTrace).mode === "auto"
              ? (data.routeTrace as RouteTrace)
              : undefined;

          const hasQuestion =
            pendingQ &&
            typeof pendingQ.question === "string" &&
            Array.isArray(pendingQ.options);
          const actionChips = sanitizeActionChips(data.actionChips);

          const finalizedAssistant: ChatMessageRecord = {
            id: assistantId,
            role: "assistant",
            content: reply,
            metadata:
              hasQuestion || routeTrace || actionChips.length > 0
                ? {
                    ...(hasQuestion
                      ? {
                          question: {
                            text: pendingQ.question!,
                            options: pendingQ.options!,
                            topic: pendingQ.topic,
                          },
                        }
                      : {}),
                    ...(routeTrace ? { route: routeTrace } : {}),
                    ...(actionChips.length > 0 ? { actionChips } : {}),
                  }
                : null,
            createdAt: new Date(),
          };

          if (streamPillsSnapshot.length > 0) {
            setPillsByMessageId((prev) => ({
              ...prev,
              [assistantId]: streamPillsSnapshot,
            }));
          }

          setMessages((prev) => [...prev, finalizedAssistant]);
          setStreamingReply("");
          setStreamingRoute(null);

          if (Array.isArray(data.pendingProposals)) {
            onProposalsUpdated?.(
              data.pendingProposals as JarvisProposalRecord[],
            );
          } else {
            const createdList = Array.isArray(data.createdProposals)
              ? data.createdProposals
              : Array.isArray(data.proposals)
                ? data.proposals
                : [];
            if (createdList.length > 0) {
              getPendingProposalsAction()
                .then((pRes) => {
                  if (pRes.success && pRes.proposals) {
                    onProposalsUpdated?.(pRes.proposals);
                  }
                })
                .catch(() => {});
            }
          }

          const doneDomains = Array.isArray(data.mutatedDomains)
            ? (data.mutatedDomains as MutatedDomain[])
            : [];
          const doneFinance =
            (data.financeSummary as FinanceSummaryData | null | undefined) ??
            undefined;
          if (doneDomains.length > 0 || doneFinance) {
            syncDomains(doneDomains, doneFinance);
          }
          return;
        }

        if (eventType === "error") {
          setErrorMessage(
            typeof data.message === "string" ? data.message : "Stream failed.",
          );
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });

        let boundary = sseBuffer.indexOf("\n\n");
        while (boundary !== -1) {
          const rawEvent = sseBuffer.slice(0, boundary).trim();
          sseBuffer = sseBuffer.slice(boundary + 2);
          if (rawEvent) {
            processBlock(rawEvent);
          }
          boundary = sseBuffer.indexOf("\n\n");
        }
      }

      if (sseBuffer.trim()) {
        processBlock(sseBuffer.trim());
      }

      if (!doneReceived) {
        setStreamingReply((pendingText) => {
          if (pendingText.trim()) {
            setMessages((prev) => [
              ...prev,
              {
                id: `assistant_partial_${Date.now()}`,
                role: "assistant",
                content: pendingText,
                createdAt: new Date(),
              },
            ]);
          }
          return "";
        });
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : "Tool execution encountered an error.",
        );
        setMessages((prev) => prev.filter((m) => m.id !== tempUserMsg.id));
      }
    } finally {
      abortStreamRef.current = null;
      setIsStreaming(false);
    }
  };

  const handleSend = (e?: React.FormEvent) => {
    e?.preventDefault();
    void submitMessage(inputText);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (e.nativeEvent.isComposing || e.keyCode === 229) {
        return;
      }
      void submitMessage(inputText);
    }
  };

  const handleClear = () => {
    setErrorMessage(null);
    setProposalFeedback(null);
    abortStreamRef.current?.abort();
    startClearing(async () => {
      const res = await clearTestChatAction();
      if (res.success) {
        setMessages([]);
        setActivePills([]);
        setPillsByMessageId({});
        setStreamingReply("");
      } else {
        setErrorMessage(res.error || "Failed to clear history.");
      }
    });
  };

  const latestMessage =
    messages.length > 0 ? messages[messages.length - 1] : null;
  const activeQuestion =
    !isStreaming &&
    latestMessage?.role === "assistant" &&
    latestMessage.metadata?.question &&
    !latestMessage.metadata.question.answeredAt
      ? latestMessage.metadata.question
      : null;

  const latestAssistantReply =
    [...messages].reverse().find((m) => m.role === "assistant")?.content ?? "";

  const renderPillBadge = (pill: LiveToolPill) => (
    <Badge
      key={pill.id}
      data-testid="sse-tool-pill"
      className={
        pill.status === "done"
          ? "border-emerald/45 bg-emerald/10 text-emerald text-[10px] font-mono px-2 py-0.5 gap-1 tabular-nums"
          : pill.status === "error"
            ? "border-danger/45 bg-danger/10 text-danger text-[10px] font-mono px-2 py-0.5 gap-1 tabular-nums"
            : "border-arc/45 bg-arc/10 text-arc text-[10px] font-mono px-2 py-0.5 gap-1"
      }
    >
      {pill.status === "running" ? (
        <Loader2 className="size-2.5 animate-spin" aria-hidden="true" />
      ) : pill.status === "done" ? (
        <Check className="size-2.5" aria-hidden="true" />
      ) : (
        <AlertTriangle className="size-2.5" aria-hidden="true" />
      )}
      <span>{pill.name}()</span>
      {typeof pill.latencyMs === "number" && (
        <span className="opacity-85 tabular-nums">{pill.latencyMs}ms</span>
      )}
    </Badge>
  );

  return (
    <Card className="relative rounded-xl border-line bg-surface p-0 flex flex-col h-full min-h-140 overflow-hidden">
      {/* Due Reminder Banner (visible while tab is open, dismissible per notice) */}
      {webReminders.length > 0 && (
        <div
          role="status"
          aria-live="polite"
          data-testid="web-reminder-banner"
          className="border-b border-amber/40 bg-amber/10 px-4 py-2.5 space-y-1.5 shrink-0"
        >
          {webReminders.map((notice) => (
            <div
              key={notice.id}
              className="flex items-center justify-between gap-2 text-xs"
            >
              <div className="flex items-center gap-2 min-w-0">
                <BellRing
                  className="size-3.5 text-amber shrink-0"
                  aria-hidden="true"
                />
                <span className="font-medium text-ink truncate">
                  {notice.message}
                </span>
                <span className="text-[10px] font-mono text-amber/90 shrink-0 tabular-nums">
                  {formatIstDateTimeShort(notice.dueAt)}
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleDismissReminder(notice.id)}
                aria-label={`Dismiss reminder: ${notice.message}`}
                className="h-6 px-2 text-[10px] font-mono text-mute hover:text-ink shrink-0"
              >
                Dismiss
              </Button>
            </div>
          ))}
        </div>
      )}

      {isLiveCallOpen ? (
        <LiveCallStage
          messages={messages}
          proposals={proposals}
          proposalFeedback={proposalFeedback}
          onClose={() => setIsLiveCallOpen(false)}
          onVoiceTurnComplete={handleVoiceTurnComplete}
          latestAssistantReply={latestAssistantReply}
          onApproveProposal={handleApproveProposal}
          onSkipProposal={handleSkipProposal}
          isProposalPending={isProposalPending}
          resolvingProposalId={resolvingProposalId}
        />
      ) : (
        <>
          {/* Minimal Transcript Header */}
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5 shrink-0 gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h2 className="text-xs font-mono uppercase tracking-widest text-ink-soft">
                Transcript
              </h2>
              {proposals.length > 0 && (
                <Badge className="border-amber/45 bg-amber/10 text-amber text-[10px] font-mono px-2 py-0 tabular-nums">
                  {proposals.length} awaiting approval
                </Badge>
              )}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleClear}
              disabled={isClearing || messages.length === 0}
              className="text-[11px] font-mono text-mute hover:text-danger h-7 px-2 shrink-0"
            >
              {isClearing ? "Clearing..." : "Clear"}
            </Button>
          </div>

          {/* Error alert */}
          {errorMessage && (
            <div
              role="alert"
              className="bg-danger/10 border-b border-danger/35 px-4 py-2 text-xs text-danger"
            >
              {errorMessage}
            </div>
          )}

          {/* Proposal resolution live announcement */}
          <div aria-live="polite" className="px-4">
            {proposalFeedback && (
              <p
                role="status"
                className={
                  proposalFeedback.tone === "emerald"
                    ? "mt-2 rounded border border-emerald/40 bg-emerald/10 px-3 py-1.5 text-xs font-mono text-emerald"
                    : "mt-2 rounded border border-danger/40 bg-danger/10 px-3 py-1.5 text-xs font-mono text-danger"
                }
              >
                {proposalFeedback.text}
              </p>
            )}
          </div>

          {/* Conversation Stage */}
          <div className="relative flex-1 flex flex-col min-h-85">
            <div
              ref={chatContainerRef}
              className="flex-1 overflow-y-auto p-4 space-y-3 bg-bg/50 max-h-135 font-body"
            >
              {messages.length === 0 &&
              !isStreaming &&
              proposals.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-center text-mute text-xs space-y-2">
                  <p className="font-display text-lg font-bold uppercase text-ink">
                    Ready for commands
                  </p>
                  <p className="max-w-xs text-[11px] leading-relaxed font-mono">
                    Set targets, log tasks or habits, search the web, or start a
                    Live Call below.
                  </p>
                </div>
              ) : (
                <>
                  {messages.map((msg, idx) => {
                    const isLatestBubble = idx === messages.length - 1;
                    const showOptions =
                      isLatestBubble &&
                      activeQuestion !== null &&
                      activeQuestion.options.length > 0;
                    const msgPills = pillsByMessageId[msg.id] ?? [];

                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${
                          msg.role === "user" ? "items-end" : "items-start"
                        }`}
                      >
                        <div className="flex items-center gap-2 mb-0.5 px-1">
                          <span
                            className={`text-[10px] font-mono font-bold uppercase ${
                              msg.role === "user" ? "text-amber" : "text-arc"
                            }`}
                          >
                            {msg.role === "user" ? "Divyesh" : "JARVIS"}
                          </span>
                          <span className="text-[9px] text-mute font-mono tabular-nums">
                            {formatIstTime(msg.createdAt)}
                          </span>
                        </div>

                        {msg.role === "assistant" && msg.metadata?.route && (
                          <RouteTraceBadges route={msg.metadata.route} />
                        )}

                        {msgPills.length > 0 && msg.role === "assistant" && (
                          <div className="flex flex-wrap gap-1.5 mb-1.5">
                            {msgPills.map(renderPillBadge)}
                          </div>
                        )}

                        <div
                          className={`rounded-xl px-3.5 py-2.5 max-w-xl text-xs leading-relaxed ${
                            msg.role === "user"
                              ? "bg-surface border border-line text-ink"
                              : "bg-bg/90 border border-arc/30 text-ink"
                          }`}
                        >
                          {msg.role === "assistant" ? (
                            <AssistantMarkdown content={msg.content} />
                          ) : (
                            <p className="whitespace-pre-wrap">{msg.content}</p>
                          )}
                        </div>

                        {msg.role === "assistant" && (
                          <MessageFeedbackControls
                            messageId={msg.id}
                            routeAgentLabel={
                              msg.metadata?.route?.agents?.[0]?.agent ?? null
                            }
                          />
                        )}

                        {msg.role === "assistant" &&
                          Array.isArray(msg.metadata?.actionChips) &&
                          msg.metadata.actionChips.length > 0 &&
                          (() => {
                            const pendingPropIds = new Set(
                              proposals.map((p) => p.id),
                            );
                            const chipsList = msg.metadata?.actionChips ?? [];
                            const visibleChips = chipsList.filter(
                              (c) =>
                                (c.kind !== "proposal_approve" &&
                                  c.kind !== "proposal_reject") ||
                                !pendingPropIds.has(c.proposalId),
                            );
                            if (visibleChips.length === 0) return null;

                            return (
                              <div
                                role="group"
                                aria-label="Quick actions"
                                data-testid="message-action-chips"
                                className="flex flex-wrap items-center gap-1.5 mt-2 max-w-xl"
                              >
                                {visibleChips.map((rawChip) => {
                                  const slotKey = `${msg.id}:${rawChip.id}`;
                                  const slotState = quickActionState[slotKey];
                                  const activeChip =
                                    slotState?.settled ?? rawChip;
                                  const isBusy = Boolean(slotState?.loading);

                                  if (activeChip.kind === "gmail_open_draft") {
                                    return (
                                      <a
                                        key={slotKey}
                                        href={activeChip.draftUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        data-testid="action-chip-link"
                                        className="inline-flex items-center gap-1.5 rounded-full border border-arc/50 bg-arc/10 px-3 py-1 text-[11px] font-mono text-arc hover:bg-arc/20 transition-colors focus-visible:outline-2 focus-visible:outline-arc"
                                      >
                                        <ExternalLink
                                          className="size-3"
                                          aria-hidden="true"
                                        />
                                        {activeChip.label}
                                      </a>
                                    );
                                  }

                                  const isUndoVariant =
                                    activeChip.kind === "task_not_done" ||
                                    activeChip.kind === "habit_unmark" ||
                                    activeChip.kind === "proposal_reject";
                                  const isSettled = Boolean(slotState?.settled);

                                  return (
                                    <Button
                                      key={slotKey}
                                      type="button"
                                      size="sm"
                                      disabled={isBusy}
                                      data-testid="action-chip"
                                      aria-pressed={isSettled}
                                      onClick={() =>
                                        void handleQuickActionChipClick(
                                          msg.id,
                                          activeChip,
                                        )
                                      }
                                      className={
                                        isSettled
                                          ? "h-7 rounded-full border border-emerald/55 bg-emerald/15 px-3 font-mono text-[11px] text-emerald hover:bg-emerald/25 transition-colors gap-1.5"
                                          : isUndoVariant
                                            ? "h-7 rounded-full border border-line bg-surface px-3 font-mono text-[11px] text-ink-soft hover:border-amber/60 hover:text-amber transition-colors gap-1.5"
                                            : "h-7 rounded-full border border-arc/50 bg-arc/10 px-3 font-mono text-[11px] text-arc hover:bg-arc/20 transition-colors gap-1.5"
                                      }
                                    >
                                      {isBusy ? (
                                        <Loader2
                                          className="size-3 animate-spin"
                                          aria-hidden="true"
                                        />
                                      ) : isSettled ? (
                                        <Check
                                          className="size-3"
                                          aria-hidden="true"
                                        />
                                      ) : null}
                                      <span>{activeChip.label}</span>
                                    </Button>
                                  );
                                })}
                              </div>
                            );
                          })()}

                        {showOptions && (
                          <div
                            role="group"
                            aria-label="Question choices"
                            data-testid="chat-choice-options"
                            className="flex flex-wrap gap-2 mt-2 max-w-xl"
                          >
                            {activeQuestion.options.map((optionLabel) => (
                              <Button
                                key={optionLabel}
                                type="button"
                                size="sm"
                                disabled={isStreaming}
                                onClick={() => void submitMessage(optionLabel)}
                                className="border-amber/50 bg-amber/10 text-amber hover:bg-amber hover:text-bg font-mono text-xs h-8 px-3 transition-colors"
                              >
                                {optionLabel}
                              </Button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* Streaming assistant turn + live SSE tool pills */}
                  {isStreaming && (
                    <div className="flex flex-col items-start">
                      <div className="flex items-center gap-2 mb-1 px-1">
                        <span className="text-[10px] font-mono font-bold uppercase text-arc">
                          JARVIS
                        </span>
                        <span className="text-[10px] font-mono text-mute">
                          streaming
                        </span>
                      </div>

                      {streamingRoute && (
                        <LiveStreamingRouteBadges liveRoute={streamingRoute} />
                      )}

                      {activePills.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mb-1.5">
                          {activePills.map(renderPillBadge)}
                        </div>
                      )}

                      {streamingReply ? (
                        <div className="rounded-xl px-3.5 py-2.5 max-w-xl text-xs leading-relaxed bg-bg/90 border border-arc/35 text-ink">
                          <AssistantMarkdown content={streamingReply} />
                        </div>
                      ) : (
                        activePills.length === 0 && (
                          <div
                            role="status"
                            className="flex items-center gap-2 text-xs text-mute font-mono py-1"
                          >
                            <Loader2
                              className="size-3.5 animate-spin text-arc"
                              aria-hidden="true"
                            />
                            <span>Responding...</span>
                          </div>
                        )
                      )}
                    </div>
                  )}

                  {/* Pending Proposal Cards rendered inline in transcript */}
                  {proposals.length > 0 && (
                    <div
                      className="space-y-2.5 pt-2"
                      data-testid="transcript-proposals"
                    >
                      {proposals.map((proposal) => {
                        const isBusy =
                          isProposalPending &&
                          resolvingProposalId === proposal.id;
                        return (
                          <div
                            key={proposal.id}
                            data-testid="transcript-proposal-card"
                            className="rounded-xl border border-amber/60 bg-amber/10 p-3.5 space-y-2.5 max-w-xl"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Badge className="border-amber/50 bg-amber/15 text-amber font-mono text-[10px] uppercase">
                                  Pending Approval · {proposal.source}
                                </Badge>
                                <span className="text-[10px] font-mono uppercase text-mute">
                                  {proposal.kind.replace(/_/g, " ")}
                                </span>
                              </div>
                              <span className="inline-flex items-center gap-1 text-[10px] font-mono text-mute tabular-nums">
                                <Clock className="size-3" aria-hidden="true" />
                                {formatProposalExpiryHint(
                                  proposal.expiresAt,
                                  mountedNowMs,
                                )}
                              </span>
                            </div>

                            <p className="text-xs font-medium text-ink leading-relaxed tabular-nums">
                              {proposal.summary}
                            </p>

                            <div className="flex items-center gap-2">
                              <Button
                                type="button"
                                size="sm"
                                disabled={isBusy}
                                aria-label={`Approve proposal: ${proposal.summary}`}
                                onClick={() => handleApproveProposal(proposal)}
                                className="bg-emerald text-bg hover:bg-emerald/90 font-mono text-xs h-8 px-3 font-bold gap-1 disabled:opacity-50"
                              >
                                <Check
                                  className="size-3.5"
                                  aria-hidden="true"
                                />
                                {isBusy ? "Approving..." : "Approve"}
                              </Button>
                              <Button
                                type="button"
                                variant="default"
                                size="sm"
                                disabled={isBusy}
                                aria-label={`Skip proposal: ${proposal.summary}`}
                                onClick={() => handleSkipProposal(proposal)}
                                className="border-line text-ink-soft hover:border-danger/60 hover:text-danger font-mono text-xs h-8 px-3 gap-1 disabled:opacity-50"
                              >
                                <X className="size-3.5" aria-hidden="true" />
                                {isBusy ? "Skipping..." : "Skip"}
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}

      {/* Horizontal telemetry strip on <lg right above composer */}
      <TodaySnapshot
        className="lg:hidden mx-3 mb-2"
        goals={lifeOsGoals}
        habits={habits}
        tasks={workspaceOpenTasks}
        onHabitsUpdated={(next) => onHabitsUpdated?.(next)}
        onTaskCompleted={(taskId) =>
          onWorkspaceTasksUpdated?.(
            workspaceOpenTasks.filter((t) => t.id !== taskId),
          )
        }
      />

      {/* Bottom Anchored Composer (hidden while Live Call voice stage is open) */}
      {!isLiveCallOpen && (
        <form
          onSubmit={handleSend}
          className="border-t border-line bg-surface p-3 flex gap-2 items-end shrink-0"
        >
          <label htmlFor="center-chat-input" className="sr-only">
            Message JARVIS
          </label>
          <Textarea
            id="center-chat-input"
            name="message"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Message JARVIS or type yes to approve a single pending proposal..."
            rows={2}
            className="text-xs resize-none min-h-12 rounded-lg"
            disabled={isStreaming}
          />
          <Button
            type="button"
            variant="default"
            onClick={() => setIsLiveCallOpen(true)}
            data-testid="live-call-trigger"
            aria-label="Open Live Call stage"
            className="rounded-lg border-arc/50 bg-arc/10 text-arc hover:bg-arc/20 font-mono font-bold shrink-0 h-10 px-3 text-xs gap-1.5"
          >
            <PhoneCall className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Live Call</span>
          </Button>
          <Button
            type="submit"
            disabled={isStreaming || !inputText.trim()}
            className="rounded-lg bg-amber text-bg font-mono font-bold hover:bg-amber/90 shrink-0 h-10 px-4 text-xs"
          >
            {isStreaming ? "Streaming..." : "Send"}
          </Button>
        </form>
      )}
    </Card>
  );
}
