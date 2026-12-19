/**
 * @file today-hud-client.tsx
 * @description Spatial Neural Core Today HUD mirroring `JARVIS · Neural Core`
 *              with real-time Connected Tools matrix, live SSE Glass-box trace,
 *              Today Pulse, IST Routines, Orbital Loom, and live Command Dock.
 *
 * @author Divyesh
 * @created 2026-12-15
 */

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ExecutionConsole } from "../agent-inbox";
import { AppOrbit, FocusList } from "./workspace";
import "./command.css";
import {
  Check,
  Mail,
  Mic,
  MicOff,
  Play,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import {
  AgentModelBar,
  splitModelSelection,
} from "@/components/jarvis/agent-model-bar";
import { JarvisHudNav } from "@/components/jarvis/jarvis-hud-nav";
import { RequestActions } from "@/components/jarvis/request-actions";
import { TurnActionCards } from "@/components/jarvis/turn-action-cards";
import { ConnectedToolsPanel } from "@/components/jarvis/today/connected-tools-panel";
import {
  BRAIN_REGIONS,
  NeuralCoreCanvas,
  type BrainRegionSpec,
  type LoomLeafSelection,
  type NeuralCoreHandle,
} from "@/components/jarvis/today/neural-core-canvas";
import { JarvisMarkdown } from "@/components/jarvis/shared/jarvis-markdown";
import { SaveToObsidianDialog } from "@/components/jarvis/shared/save-to-obsidian-dialog";
import { VoiceStagePanel } from "@/components/jarvis/voice/voice-stage";
import type {
  BrainRegionId,
  BrowserChoiceDto,
  BrowserLaunchedDto,
  ConnectedToolDto,
  JobApplicationDto,
  MediaActionDto,
  MediaStateDto,
  ProactiveNotificationDto,
  SavedNoteDto,
  SkillSuggestionDto,
  TodaySnapshotDto,
  ToolCallEventDto,
  TurnProposalDto,
} from "@/components/jarvis/types";
import { useJarvisLiveStream } from "@/hooks/use-jarvis-live-stream";
import { useJarvisVoice } from "@/hooks/use-jarvis-voice";
import { cn } from "@/lib/cn";
import { formatIstTime } from "@/lib/ist-format";
import { DEFAULT_LIVE_CALL_CONFIG } from "@/lib/voice-provider";

type InspectorState =
  | { kind: "region"; region: BrainRegionSpec }
  | { kind: "tool"; tool: ConnectedToolDto }
  | { kind: "loom"; loom: LoomLeafSelection }
  | { kind: "event"; event: ToolCallEventDto };

const QUICK_PROMPTS = [
  "Log ₹500 lunch and remind me to hit the gym",
  "What do you remember about my resume?",
  "Show my open tasks and habits",
  "Run Job Scout",
] as const;

const DEFAULT_REGION: BrainRegionSpec = BRAIN_REGIONS[1] ?? {
  id: "planner",
  name: "Planner",
  anatomy: "Prefrontal cortex",
  x: 0,
  y: 0.45,
  z: 0.89,
  description:
    "Structured multi-region fan-out splitting complex turns into parallel tasks.",
};

function formatClock(timeZone: string, withSeconds: boolean): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      second: withSeconds ? "2-digit" : undefined,
      hour12: false,
    }).format(new Date());
  } catch {
    return "--:--";
  }
}

function DailyBrief({
  snapshot,
  minutes,
}: {
  snapshot: TodaySnapshotDto;
  minutes: number;
}) {
  const info = snapshot.briefing;
  const [enabled, setEnabled] = useState(false);
  const [hidden, setHidden] = useState("");
  const [snooze, setSnooze] = useState(0);
  const [now, setNow] = useState(0);
  useEffect(() => {
    const tick = () => {
      setNow(Date.now());
      setEnabled(localStorage.getItem("jv.brief") === "on");
      setHidden(localStorage.getItem("jv.dismissed") ?? "");
      setSnooze(Number(localStorage.getItem("jv.snooze")));
    };
    tick();
    const timer = window.setInterval(tick, 60000);
    return () => window.clearInterval(timer);
  }, []);
  if (!info) return null;
  const habits = snapshot.pulse.habits;
  return (
    <div className="mt-3 border-t border-cd-line text-sm text-cd-text">
      <label className="flex min-h-11 items-center gap-2">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => {
            const checked = e.target.checked;
            localStorage.setItem("jv.brief", checked ? "on" : "off");
            setEnabled(checked);
          }}
        />
        Daily briefing · 8 am–9 pm IST
      </label>
      {enabled &&
        minutes >= 480 &&
        minutes < 1260 &&
        hidden !== info.day &&
        now >= snooze && (
          <div className="space-y-2">
            <p>
              {info.overdue
                ? "Review missed deadlines first."
                : "Check today’s commitments before taking on more work."}
            </p>
            <Link className="block underline" href="/life-os">
              {info.overdue} overdue · {info.dueToday} due today ·{" "}
              {info.upcoming} due in the next two days
            </Link>
            <p>
              {info.reminders} reminders today · {habits.completed}/
              {habits.total} habits completed
            </p>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                className="min-h-11"
                onClick={() => {
                  const until = Date.now() + 3600000;
                  localStorage.setItem("jv.snooze", String(until));
                  setSnooze(until);
                }}
              >
                Snooze 1 hour
              </button>
              <button
                type="button"
                className="min-h-11"
                onClick={() => {
                  localStorage.setItem("jv.dismissed", info.day);
                  setHidden(info.day);
                }}
              >
                Dismiss today
              </button>
            </div>
          </div>
        )}
    </div>
  );
}

export function TodayHudClient() {
  const [cancelError, setCancelError] = useState("");
  const [apps, setApps] = useState(true);
  const [workers, setWorkers] = useState(0);
  const [signal, setSignal] = useState("");
  const timeout = useRef<number | null>(null);
  const onActivity = useCallback((count: number, state: string) => {
    setWorkers(count);
    if (state) {
      setSignal(
        state === "Ready" ? "completed" : state === "Cancelled" ? "" : "error",
      );
      if (timeout.current !== null) window.clearTimeout(timeout.current);
      timeout.current = window.setTimeout(() => setSignal(""), 3400);
    }
  }, []);
  useEffect(
    () => () => {
      if (timeout.current !== null) window.clearTimeout(timeout.current);
    },
    [],
  );
  const [snapshot, setSnapshot] = useState<TodaySnapshotDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [promptInput, setPromptInput] = useState("");
  const [agentId, setAgentId] = useState("auto");
  const [modelValue, setModelValue] = useState("");
  const [turning, setTurning] = useState(false);
  const [gmailSyncing, setGmailSyncing] = useState(false);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [proactiveItems, setProactiveItems] = useState<
    ProactiveNotificationDto[]
  >([]);
  const [lastReply, setLastReply] = useState<{
    reply: string;
    runId?: string;
    model: string;
    agents?: string[];
    regions: string[];
    clarificationOptions?: string[];
    proposals?: TurnProposalDto[];
    browserChoice?: BrowserChoiceDto | null;
    browserLaunched?: BrowserLaunchedDto | null;
    notesSaved?: SavedNoteDto[];
    skillSuggestion?: SkillSuggestionDto | null;
    jobListings?: JobApplicationDto[];
    mediaAction?: MediaActionDto | null;
  } | null>(null);
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [decisionError, setDecisionError] = useState("");
  const [decidedProposals, setDecidedProposals] = useState<
    Record<string, string>
  >({});
  const decidedProposalsRef = useRef<Record<string, string>>({});
  const turnAbortRef = useRef<AbortController | null>(null);
  const skillAbortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    decidedProposalsRef.current = decidedProposals;
  }, [decidedProposals]);
  const [mobilePane, setMobilePane] = useState<"core" | "left" | "right">(
    "core",
  );
  const [voicePrefs, setVoicePrefs] = useState({
    speechLocale: "en-IN",
    silenceDurationMs: 700,
    voiceCallAutoSend: true,
    liveCall: { ...DEFAULT_LIVE_CALL_CONFIG },
  });
  const [clocks, setClocks] = useState({
    ist: "--:--:--",
    istShort: "--:--",
    pt: "--:--",
    et: "--:--",
  });
  const [inspector, setInspector] = useState<InspectorState>({
    kind: "region",
    region: DEFAULT_REGION,
  });

  const coreRef = useRef<NeuralCoreHandle | null>(null);
  const traceEndRef = useRef<HTMLDivElement | null>(null);

  const {
    activeRuns,
    events,
    streamingReplies,
    skillSuggestions,
    connected,
    activeToolIds,
    activeOrbitIds,
    subscribeSignals,
    seedSnapshot,
  } = useJarvisLiveStream();

  const fetchToday = useCallback(
    async (seedTelemetry = false) => {
      try {
        const res = await fetch("/api/jarvis/today", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as TodaySnapshotDto;
        setSnapshot(data);
        void fetch("/api/jarvis/proactive/notifications?limit=5", {
          cache: "no-store",
        })
          .then(async (pRes) => {
            if (!pRes.ok) return;
            const pData = (await pRes.json()) as {
              notifications?: ProactiveNotificationDto[];
            };
            if (Array.isArray(pData.notifications)) {
              setProactiveItems(pData.notifications);
            }
          })
          .catch(() => {});
        if (data.pendingProposals.length < 15) {
          const pendingSet = new Set(data.pendingProposals.map((p) => p.id));
          setLastReply((prev) => {
            if (!prev?.proposals?.length) return prev;
            let changed = false;
            const nextProposals = prev.proposals.map((p) => {
              if (p.status === "pending" && !pendingSet.has(p.proposalId)) {
                changed = true;
                return {
                  ...p,
                  status:
                    decidedProposalsRef.current[p.proposalId] ?? "resolved",
                };
              }
              return p;
            });
            return changed ? { ...prev, proposals: nextProposals } : prev;
          });
        }
        if (seedTelemetry && data.telemetry) {
          seedSnapshot(
            data.telemetry.activeRuns ?? [],
            data.telemetry.recentEvents ?? [],
          );
        }
      } catch (err) {
        console.error("Failed to fetch /api/jarvis/today:", err);
      } finally {
        setLoading(false);
      }
    },
    [seedSnapshot],
  );

  useEffect(() => {
    let active = true;
    fetch("/api/jarvis/today", { cache: "no-store" })
      .then((res) =>
        res.ok ? (res.json() as Promise<TodaySnapshotDto>) : null,
      )
      .then((data) => {
        if (!active || !data) return;
        setSnapshot(data);
        if (data.telemetry) {
          seedSnapshot(
            data.telemetry.activeRuns ?? [],
            data.telemetry.recentEvents ?? [],
          );
        }
      })
      .catch((err) => {
        console.error("Failed to fetch /api/jarvis/today:", err);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [seedSnapshot]);

  useEffect(() => {
    void fetch("/api/jarvis/settings", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          s: {
            voiceCallAutoSend?: boolean;
            voiceFallbackConfig?: {
              speechLocale?: string;
              turnDetection?: { silenceDurationMs?: number };
              liveCall?: typeof DEFAULT_LIVE_CALL_CONFIG;
            };
          } | null,
        ) => {
          if (!s) return;
          const vc = s.voiceFallbackConfig ?? {};
          setVoicePrefs({
            speechLocale: vc.speechLocale ?? "en-IN",
            silenceDurationMs: vc.turnDetection?.silenceDurationMs ?? 700,
            voiceCallAutoSend: s.voiceCallAutoSend ?? true,
            liveCall: {
              ...DEFAULT_LIVE_CALL_CONFIG,
              ...vc.liveCall,
            },
          });
        },
      )
      .catch(() => {});
  }, []);

  // Refresh pulse/tool counts when runs complete
  const prevActiveCount = useRef(0);
  useEffect(() => {
    if (prevActiveCount.current > 0 && activeRuns.length === 0) {
      void fetchToday(false);
    }
    prevActiveCount.current = activeRuns.length;
  }, [activeRuns.length, fetchToday]);

  // Live IST + World clocks
  useEffect(() => {
    const tick = () => {
      setClocks({
        ist: formatClock("Asia/Kolkata", true),
        istShort: formatClock("Asia/Kolkata", false),
        pt: formatClock("America/Los_Angeles", false),
        et: formatClock("America/New_York", false),
      });
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Auto-scroll SSE trace
  useEffect(() => {
    const list = traceEndRef.current?.parentElement;
    if (list) list.scrollTop = list.scrollHeight;
  }, [events.length]);

  const currentIstMinutes = useMemo(() => {
    const parts = clocks.istShort.split(":");
    if (parts.length !== 2) return -1;
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : -1;
  }, [clocks.istShort]);

  const routinesWithState = useMemo(() => {
    const items = snapshot?.routines ?? [];
    let foundNext = false;
    return items.map((r) => {
      const [hh = NaN, mm = NaN] = r.timeIst.split(":").map(Number);
      const mins =
        Number.isFinite(hh) && Number.isFinite(mm) ? hh * 60 + mm : 0;
      const isRunning = activeRuns.some((run) => run.triggerRefId === r.id);
      let state: "running" | "fired" | "next" | "queued" = "queued";
      if (isRunning) {
        state = "running";
      } else if (currentIstMinutes >= 0 && mins <= currentIstMinutes) {
        state = "fired";
      } else if (!foundNext) {
        foundNext = true;
        state = "next";
      }
      return { ...r, state };
    });
  }, [snapshot?.routines, activeRuns, currentIstMinutes]);

  const handleTurn = async (rawPrompt: string) => {
    const prompt = rawPrompt.trim();
    if (!prompt || turning) return;
    setTurning(true);
    setPromptInput("");
    coreRef.current?.pulseRegion("router", null, 1800);
    const { providerOverride, modelOverride } = splitModelSelection(modelValue);

    turnAbortRef.current?.abort();
    const ctrl = new AbortController();
    turnAbortRef.current = ctrl;

    try {
      const res = await fetch("/api/jarvis/turn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt,
          saveMessages: true,
          agentId,
          providerOverride,
          modelOverride,
        }),
        signal: ctrl.signal,
      });
      if (res.ok) {
        const data = (await res.json()) as {
          reply: string;
          runId?: string;
          cancelled?: boolean;
          model: string;
          agents?: string[];
          regions: string[];
          clarificationOptions?: string[];
          proposals?: TurnProposalDto[];
          browserChoice?: BrowserChoiceDto | null;
          browserLaunched?: BrowserLaunchedDto | null;
          notesSaved?: SavedNoteDto[];
          skillSuggestion?: SkillSuggestionDto | null;
          jobListings?: JobApplicationDto[];
          mediaAction?: MediaActionDto | null;
          mediaState?: MediaStateDto | null;
        };
        if (data.cancelled || ctrl.signal.aborted) return;
        if (
          typeof window !== "undefined" &&
          (data.mediaAction || data.mediaState)
        ) {
          window.dispatchEvent(
            new CustomEvent("jarvis:media-action", {
              detail: {
                mediaAction: data.mediaAction,
                mediaState: data.mediaState,
              },
            }),
          );
        }
        setLastReply({
          reply: data.reply,
          runId: data.runId,
          model: data.model,
          agents: data.agents,
          regions: data.regions ?? [],
          clarificationOptions: data.clarificationOptions,
          proposals: data.proposals,
          browserChoice: data.browserChoice,
          browserLaunched: data.browserLaunched,
          notesSaved: data.notesSaved,
          skillSuggestion: data.skillSuggestion,
          jobListings: data.jobListings,
          mediaAction: data.mediaAction,
        });
        await fetchToday(false);
      }
    } catch (err) {
      if (
        ctrl.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      console.error("Turn failed:", err);
    } finally {
      if (turnAbortRef.current === ctrl) {
        turnAbortRef.current = null;
      }
      setTurning(false);
    }
  };

  const { providerOverride: voiceProv, modelOverride: voiceModel } =
    splitModelSelection(modelValue);
  const voice = useJarvisVoice({
    agentId,
    providerOverride: voiceProv,
    modelOverride: voiceModel,
    autoSpeak: true,
    defaultLiveMode: voicePrefs.voiceCallAutoSend,
    silenceDurationMs: voicePrefs.silenceDurationMs,
    speechLocale: voicePrefs.speechLocale,
    liveCall: voicePrefs.liveCall,
    onEnergy: (rms) => {
      coreRef.current?.setAudioEnergy(rms);
    },
    onTurnResult: (data) => {
      const ext = data as unknown as {
        mediaState?: MediaStateDto | null;
        mediaAction?: MediaActionDto | null;
        jobListings?: JobApplicationDto[];
      };
      if (
        typeof window !== "undefined" &&
        (ext.mediaAction || ext.mediaState)
      ) {
        window.dispatchEvent(
          new CustomEvent("jarvis:media-action", {
            detail: {
              mediaAction: ext.mediaAction,
              mediaState: ext.mediaState,
            },
          }),
        );
      }
      setLastReply({
        reply: data.reply,
        runId: data.runId,
        model: data.model,
        agents: data.agents,
        regions: data.regions ?? [],
        proposals: data.proposals,
        browserChoice: data.browserChoice,
        browserLaunched: data.browserLaunched,
        notesSaved: data.notesSaved,
        skillSuggestion: data.skillSuggestion,
        jobListings: ext.jobListings,
        mediaAction: ext.mediaAction,
      });
      void fetchToday(false);
    },
  });

  useEffect(() => {
    coreRef.current?.setVoiceMode(voice.voiceState);
  }, [voice.voiceState]);

  const handleSyncGmail = async () => {
    setGmailSyncing(true);
    coreRef.current?.pulseRegion("voice", "router", 2000);
    try {
      await fetch("/api/jarvis/gmail/sync", { method: "POST" });
      await fetchToday(false);
    } finally {
      setGmailSyncing(false);
    }
  };

  const handleBatchApproveAll = async () => {
    const ids = (snapshot?.pendingProposals ?? []).map((p) => p.id);
    if (ids.length === 0) return;
    if (decisionBusy) return;
    setDecisionBusy(true);
    setDecisionError("");
    try {
      coreRef.current?.pulseRegion("finance", "router", 2000);
      const res = await fetch("/api/jarvis/proposals/batch-decide", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proposalIds: ids, action: "approve" }),
      });
      if (res.ok) {
        const updates: Record<string, string> = {};
        const data = await res.json();
        for (const item of data.results ?? [])
          updates[item.proposalId] = item.status;
        setDecidedProposals((prev) => ({ ...prev, ...updates }));
        setLastReply((prev) =>
          prev?.proposals
            ? {
                ...prev,
                proposals: prev.proposals.map((p) => {
                  const nextStatus = updates[p.proposalId];
                  return nextStatus ? { ...p, status: nextStatus } : p;
                }),
              }
            : prev,
        );
      } else {
        const data = await res.json().catch(() => null);
        setDecisionError(
          typeof data?.detail === "string"
            ? data.detail
            : "Decision unconfirmed. Check the latest status before retrying.",
        );
      }
    } catch {
      setDecisionError(
        "Connection lost. Check the latest status before retrying.",
      );
    } finally {
      try {
        await fetchToday(false);
      } finally {
        setDecisionBusy(false);
      }
    }
  };

  const handleRunSkill = async (slug: string) => {
    coreRef.current?.pulseRegion("planner", "router", 2400);
    skillAbortRef.current?.abort();
    const ctrl = new AbortController();
    skillAbortRef.current = ctrl;
    try {
      await fetch(`/api/jarvis/skills/${slug}/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "auto", effort: "medium" }),
        signal: ctrl.signal,
      });
      await fetchToday(false);
    } catch (err) {
      if (
        ctrl.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      console.error("Skill run failed:", err);
    } finally {
      if (skillAbortRef.current === ctrl) {
        skillAbortRef.current = null;
      }
    }
  };

  const stopExecution = useCallback(() => {
    turnAbortRef.current?.abort();
    turnAbortRef.current = null;
    setTurning(false);
    voice.stopLocal();
  }, [voice]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !document.querySelector(".ja-drawer") &&
        (turning || voice.voiceState !== "idle")
      ) {
        e.preventDefault();
        stopExecution();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [stopExecution, turning, voice.voiceState]);

  const handleTriggerAction = async (kind: string | null) => {
    if (kind === "vault_sync") {
      coreRef.current?.pulseRegion("rag", "router", 2400);
      await fetch("/api/obsidian/sync", { method: "POST" });
      await fetchToday(false);
    } else if (kind === "brain_compact") {
      coreRef.current?.pulseRegion("rag", "router", 2400);
      await fetch("/api/brain/compact", { method: "POST" });
      await fetchToday(false);
    }
  };

  const handleRunRoutine = async (routineId: string, isSystem: boolean) => {
    if (isSystem) {
      if (routineId === "sys-memory-compactor") {
        await handleTriggerAction("brain_compact");
      } else {
        await handleTriggerAction("vault_sync");
      }
      return;
    }
    coreRef.current?.pulseRegion("ops", "router", 2200);
    await fetch(`/api/life-os/schedules/${routineId}/run`, { method: "POST" });
    await fetchToday(false);
  };

  const handleDecideProposal = async (
    proposalId: string,
    action: "approve" | "reject",
  ) => {
    if (decisionBusy) return;
    setDecisionBusy(true);
    setDecisionError("");
    try {
      coreRef.current?.pulseRegion("finance", "router", 2000);
      const res = await fetch(`/api/jarvis/proposals/${proposalId}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (res.ok) {
        const { status: nextStatus } = (await res.json()) as { status: string };
        setDecidedProposals((prev) => ({ ...prev, [proposalId]: nextStatus }));
        setLastReply((prev) =>
          prev?.proposals
            ? {
                ...prev,
                proposals: prev.proposals.map((p) =>
                  p.proposalId === proposalId
                    ? { ...p, status: nextStatus }
                    : p,
                ),
              }
            : prev,
        );
      } else {
        const data = await res.json().catch(() => null);
        setDecisionError(
          typeof data?.detail === "string"
            ? data.detail
            : "Decision unconfirmed. Check the latest status before retrying.",
        );
      }
    } catch {
      setDecisionError(
        "Connection lost. Check the latest status before retrying.",
      );
    } finally {
      try {
        await fetchToday(false);
      } finally {
        setDecisionBusy(false);
      }
    }
  };

  const selectedRegionId: BrainRegionId | null =
    inspector.kind === "region"
      ? inspector.region.id
      : inspector.kind === "tool"
        ? (inspector.tool.regionId as BrainRegionId)
        : inspector.kind === "event"
          ? (inspector.event.regionId as BrainRegionId)
          : null;

  // Never show a scheduled task's output as a conversation reply.
  const chats = activeRuns.filter((entry) => entry.triggerType === "chat");
  const liveChat = chats.length === 1 ? chats[0] : undefined;

  const statusText = useMemo(() => {
    if (turning) return "Thinking · routing turn";
    if (liveChat) return `Running · ${liveChat.title}`;
    if (activeRuns.length) return `Active runs · ${activeRuns.length}`;
    const sum = snapshot?.tools.summary;
    if (sum) {
      return `Idle · ${sum.connected}/${sum.total} tools connected · ${
        connected ? "SSE live" : "reconnecting"
      }`;
    }
    return loading ? "Connecting Neural Core…" : "Idle · listening";
  }, [
    turning,
    liveChat,
    activeRuns.length,
    snapshot?.tools.summary,
    connected,
    loading,
  ]);

  const pulse = snapshot?.pulse;
  const taskPct =
    pulse && pulse.tasks.total > 0
      ? Math.round((pulse.tasks.completed / pulse.tasks.total) * 100)
      : 0;
  const habitPct =
    pulse && pulse.habits.total > 0
      ? Math.round((pulse.habits.completed / pulse.habits.total) * 100)
      : 0;
  const budgetPct = pulse?.budget.percent ?? 0;
  const memCount = pulse?.memory.activeMemories ?? 0;
  const memPct = Math.min(100, Math.round((memCount / 100) * 100));

  const toggleVoice =
    voice.voiceState === "thinking" ? voice.stopLocal : voice.toggleListening;
  const phase = voice.error
    ? "error"
    : voice.voiceState !== "idle"
      ? voice.voiceState
      : turning
        ? "thinking"
        : snapshot?.pendingProposals.length
          ? "approval"
          : signal || "idle";
  return (
    <div
      data-phase={phase}
      data-workers={workers}
      data-pane={mobilePane}
      className="ja-hud relative h-screen w-screen overflow-hidden bg-cd-bg text-cd-text"
    >
      {/* Interactive 3D Point-Cloud Neural Core Canvas */}
      <NeuralCoreCanvas
        ref={coreRef}
        orbitItems={apps ? [] : (snapshot?.orbitItems ?? [])}
        selectedRegionId={selectedRegionId}
        activeToolIds={activeToolIds}
        activeOrbitIds={activeOrbitIds}
        subscribeSignals={subscribeSignals}
        onSelectRegion={(region) => setInspector({ kind: "region", region })}
        onClickCoreOrb={toggleVoice}
        onSelectOrbitLoom={(loom) => {
          if (loom) {
            setInspector({ kind: "loom", loom });
          } else {
            setInspector({ kind: "region", region: DEFAULT_REGION });
          }
        }}
      />

      {apps && <AppOrbit />}
      {/* Top Center Header & Status Chip */}
      <header className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-col items-center gap-2 lg:right-84 lg:left-71">
        <JarvisHudNav compact />
        <div className="text-center">
          <h1 className="text-xl font-semibold tracking-[0.16em] text-cd-text uppercase">
            {snapshot?.assistantName || "JARVIS"}
          </h1>
          <p className="font-mono text-3xs tracking-label text-cd-muted uppercase">
            {phase} · {workers} background ·{" "}
            {connected ? "Live" : "Reconnecting"}
          </p>
          <div className="pointer-events-auto mt-1.5 inline-flex items-center gap-2 rounded-full border border-cd-line bg-cd-surface/80 px-3 py-1 font-mono text-3xs tracking-wider text-cd-text uppercase backdrop-blur-md">
            <span
              className={cn(
                "size-1.5 rounded-full",
                activeRuns.length > 0 || turning
                  ? "animate-ping bg-cd-ok"
                  : connected
                    ? "animate-pulse bg-cd-text"
                    : "bg-cd-warn",
              )}
            />
            <span className="max-w-85 truncate">{statusText}</span>
          </div>
        </div>

        <div className="ja-switch">
          <button
            type="button"
            aria-pressed={apps}
            onClick={() => {
              coreRef.current?.closeLoom();
              setApps(true);
            }}
          >
            Apps
          </button>
          <button
            type="button"
            aria-pressed={!apps}
            onClick={() => setApps(false)}
          >
            Tools
          </button>
        </div>
        {/* Mobile pane switcher */}
        <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-cd-line bg-cd-surface/85 p-1 backdrop-blur-md lg:hidden">
          {(
            [
              ["core", "Core"],
              ["left", "My day"],
              ["right", "Operations"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setMobilePane(id)}
              className={cn(
                "rounded-full px-3 py-1 font-mono text-3xs tracking-wider uppercase",
                mobilePane === id
                  ? "bg-cd-btn-bg font-semibold text-cd-btn-ink"
                  : "text-cd-muted",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      {/* Left Floating Rail */}
      <aside
        className={cn(
          "absolute inset-y-4 left-4 z-20 w-66 flex-col gap-2.5 overflow-y-auto",
          mobilePane === "left"
            ? "top-36 right-4 bottom-28 flex w-auto lg:inset-y-4 lg:right-auto lg:w-66"
            : "hidden lg:flex",
        )}
      >
        {/* Micro Apps */}
        <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          <div className="mb-1.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
            Micro apps
          </div>
          <div className="divide-y divide-cd-line/70 text-xs">
            {[
              {
                href: "/career",
                name: "Career",
                hint: "Job Scout",
              },
              { href: "/brain", name: "Second Brain", hint: "memory graph" },
              {
                href: "/life-os",
                name: "Life OS",
                hint: "tasks & goals",
              },
              {
                href: "/obsidian",
                name: "Obsidian Vault",
                hint: `${pulse?.memory.indexedNotes ?? 0} notes`,
              },
              {
                href: "/browser",
                name: "Browser Dock",
                hint: "live CDP",
              },
            ].map((app) => (
              <Link
                key={app.href}
                href={app.href}
                className="flex items-center justify-between py-1.5 text-cd-text no-underline transition-colors hover:text-white"
              >
                <span>{app.name}</span>
                <span className="font-mono text-3xs text-cd-muted uppercase">
                  {app.hint}
                </span>
              </Link>
            ))}
          </div>
        </section>

        {/* Proactive Feed & Nudges */}
        {proactiveItems.length > 0 ? (
          <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
            <div className="mb-1.5 flex items-center justify-between font-mono text-3xs tracking-label text-cd-muted uppercase">
              <span>Proactive feed</span>
              <Link
                href="/settings"
                className="text-cd-faint no-underline hover:text-cd-text"
              >
                Prefs
              </Link>
            </div>
            <div className="space-y-1.5">
              {proactiveItems.slice(0, 3).map((item) => (
                <Link
                  key={item.id}
                  href={item.actionHref || "/life-os"}
                  className="block rounded-lg border border-cd-line bg-cd-bg/60 px-2.5 py-1.5 text-2xs no-underline transition-colors hover:border-cd-text"
                >
                  <div className="truncate font-semibold text-cd-text">
                    {item.title}
                  </div>
                  <div className="truncate text-cd-muted">{item.body}</div>
                </Link>
              ))}
            </div>
          </section>
        ) : null}

        {/* Calendar · Clocks */}
        <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          <div className="font-mono text-3xs tracking-label text-cd-muted uppercase">
            Calendar · clocks
          </div>
          <div
            className="mt-1 font-mono text-2xl font-semibold tracking-tight text-cd-text"
            suppressHydrationWarning
          >
            {clocks.ist}
          </div>
          <div className="font-mono text-3xs tracking-wider text-cd-muted uppercase">
            IST · Bengaluru
          </div>
          <div className="mt-2.5 grid grid-cols-2 gap-2 border-t border-cd-line/70 pt-2">
            {[
              ["PT", clocks.pt],
              ["ET", clocks.et],
            ].map(([label, val]) => (
              <div key={label}>
                <div className="font-mono text-3xs text-cd-faint uppercase">
                  {label}
                </div>
                <div
                  className="font-mono text-xs font-semibold text-cd-text"
                  suppressHydrationWarning
                >
                  {val}
                </div>
              </div>
            ))}
          </div>
        </section>

        <FocusList />
        {/* Today Pulse */}
        <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          <div className="mb-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
            Daily progress
          </div>
          <div className="space-y-2">
            {[
              {
                label: "Tasks",
                pct: taskPct,
                value: `${pulse?.tasks.completed ?? 0}/${pulse?.tasks.total ?? 0}`,
              },
              {
                label: "Habits",
                pct: habitPct,
                value: `${pulse?.habits.completed ?? 0}/${pulse?.habits.total ?? 0}`,
              },
              {
                label: "Budget",
                pct: budgetPct,
                value: pulse?.budget.limitPaise ? `${budgetPct}%` : "—",
              },
              {
                label: "Memory",
                pct: memPct,
                value: `${memCount}`,
              },
            ].map((bar) => (
              <div
                key={bar.label}
                className="grid grid-cols-[54px_1fr_42px] items-center gap-2"
              >
                <span className="font-mono text-3xs text-cd-muted uppercase">
                  {bar.label}
                </span>
                <div className="h-1 overflow-hidden rounded-full bg-cd-line">
                  <div
                    className="h-full bg-cd-text transition-all duration-300"
                    style={{ width: `${bar.pct}%` }}
                  />
                </div>
                <span className="text-right font-mono text-2xs text-cd-text">
                  {bar.value}
                </span>
              </div>
            ))}
          </div>
          {pulse && (
            <p className="ja-budget">
              {(pulse.budget.spentPaise / 100).toLocaleString("en-IN", {
                style: "currency",
                currency: "INR",
              })}{" "}
              spent
            </p>
          )}
          {snapshot && (
            <DailyBrief snapshot={snapshot} minutes={currentIstMinutes} />
          )}
        </section>
      </aside>

      {/* Right Floating Rail */}
      <aside
        className={cn(
          "absolute inset-y-4 right-4 z-20 w-79 flex-col gap-2.5 overflow-y-auto",
          mobilePane === "right"
            ? "top-36 bottom-28 left-4 flex w-auto lg:inset-y-4 lg:left-auto lg:w-79"
            : "hidden lg:flex",
        )}
      >
        {decisionError && (
          <p role="alert" className="text-sm text-cd-muted">
            {decisionError}
          </p>
        )}
        {/* Pending Approvals Banner (when any exist) */}
        {(snapshot?.pendingProposals?.length ?? 0) > 0 ? (
          <section className="border-cd-warn/40 rounded-xl border bg-cd-surface/85 p-3 backdrop-blur-md">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-cd-warn font-mono text-3xs tracking-label uppercase">
                Approvals required ({snapshot?.pendingProposals.length})
              </span>
              {(snapshot?.pendingProposals.length ?? 0) > 1 &&
              !snapshot?.pendingProposals.some(
                (p) => p.kind === "browser_apply_submit",
              ) ? (
                <button
                  type="button"
                  disabled={decisionBusy}
                  onClick={() => void handleBatchApproveAll()}
                  className="rounded-sm bg-cd-btn-bg px-2 py-0.5 font-mono text-3xs font-semibold text-cd-btn-ink uppercase"
                >
                  Approve all
                </button>
              ) : null}
            </div>
            <div className="max-h-28 space-y-1.5 overflow-y-auto">
              {snapshot?.pendingProposals.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-cd-line bg-cd-bg/60 px-2.5 py-1.5 text-xs"
                >
                  <span className="truncate text-cd-text">{p.summary}</span>
                  {p.kind === "browser_apply_submit" ? (
                    <Link href="/browser" className="shrink-0 underline">
                      Review form
                    </Link>
                  ) : (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={decisionBusy}
                        aria-label={`Approve ${p.summary}`}
                        onClick={() =>
                          void handleDecideProposal(p.id, "approve")
                        }
                        className="rounded-sm bg-cd-btn-bg px-2 py-0.5 font-mono text-3xs font-semibold text-cd-btn-ink uppercase"
                      >
                        <Check className="inline size-3" />
                      </button>
                      <button
                        type="button"
                        disabled={decisionBusy}
                        aria-label={`Reject ${p.summary}`}
                        onClick={() =>
                          void handleDecideProposal(p.id, "reject")
                        }
                        className="rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-muted uppercase hover:text-cd-bad"
                      >
                        <X className="inline size-3" />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {/* Gmail Attention Monitor */}
        <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
              <Mail className="size-3" aria-hidden="true" />
              Gmail attention
            </span>
            <button
              type="button"
              disabled={gmailSyncing}
              onClick={() => void handleSyncGmail()}
              className="rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-text uppercase hover:border-cd-text disabled:opacity-50"
            >
              {gmailSyncing ? "Syncing…" : "Sync"}
            </button>
          </div>
          {(snapshot?.gmailAttention?.length ?? 0) === 0 ? (
            <p className="font-mono text-2xs text-cd-faint">
              No unread emails flagged for attention.
            </p>
          ) : (
            <ul className="max-h-24 space-y-1 overflow-y-auto text-xs">
              {snapshot?.gmailAttention?.map((gm) => (
                <li
                  key={gm.id}
                  className="rounded-md border border-cd-line bg-cd-bg/60 px-2 py-1"
                >
                  <div className="truncate font-medium text-cd-text">
                    {gm.subject}
                  </div>
                  <div className="truncate font-mono text-3xs text-cd-muted">
                    [{gm.urgency}] {gm.sender}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Skills Deck · Tap to Run */}
        <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
              Skills deck · tap to run
            </span>
            <Link
              href="/skills"
              className="font-mono text-3xs text-cd-faint no-underline hover:text-cd-text"
            >
              Manage
            </Link>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(snapshot?.skills ?? []).map((sk) => (
              <button
                key={sk.slug}
                type="button"
                onClick={() => void handleRunSkill(sk.slug)}
                className="rounded-md border border-cd-line bg-transparent px-2 py-1 font-mono text-3xs text-cd-text transition-colors hover:border-cd-text"
              >
                ▶ {sk.name}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void handleTriggerAction("vault_sync")}
              className="inline-flex items-center gap-1 rounded-md border border-cd-line bg-transparent px-2 py-1 font-mono text-3xs text-cd-text transition-colors hover:border-cd-text"
            >
              <RefreshCw className="size-2.5" aria-hidden="true" />
              sync-vault
            </button>
            <button
              type="button"
              onClick={() => void handleTriggerAction("brain_compact")}
              className="inline-flex items-center gap-1 rounded-md border border-cd-line bg-transparent px-2 py-1 font-mono text-3xs text-cd-text transition-colors hover:border-cd-text"
            >
              <Sparkles className="size-2.5" aria-hidden="true" />
              compact-memory
            </button>
          </div>
        </section>

        {/* Routines · IST */}
        <section className="flex min-h-0 flex-1 flex-col rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
              Routines · IST
            </span>
            <span className="font-mono text-3xs text-cd-faint">
              {routinesWithState.length}
            </span>
          </div>
          <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
            {routinesWithState.map((r) => (
              <li
                key={r.id}
                className={cn(
                  "group flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs transition-colors",
                  r.state === "next"
                    ? "bg-cd-btn-bg font-medium text-cd-btn-ink"
                    : r.state === "running"
                      ? "border border-cd-ok/40 bg-cd-ok/15 text-cd-ok"
                      : "hover:bg-cd-surface-2/70",
                )}
              >
                <div className="min-w-0">
                  <div className="truncate">{r.name}</div>
                  <div
                    className={cn(
                      "font-mono text-3xs",
                      r.state === "next"
                        ? "text-cd-btn-ink/75"
                        : "text-cd-faint",
                    )}
                  >
                    {r.timeIst} IST
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    title={`Run ${r.name} now`}
                    onClick={() => void handleRunRoutine(r.id, r.isSystem)}
                    className={cn(
                      "hidden rounded-sm p-1 group-hover:inline-flex",
                      r.state === "next"
                        ? "hover:bg-black/15"
                        : "hover:bg-cd-line",
                    )}
                  >
                    <Play className="size-3" aria-hidden="true" />
                  </button>
                  <span
                    className={cn(
                      "font-mono text-3xs uppercase",
                      r.state === "next"
                        ? "text-cd-btn-ink"
                        : r.state === "running"
                          ? "font-semibold text-cd-ok"
                          : "text-cd-muted",
                    )}
                  >
                    {r.state}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
        {/* Dynamic Inspector Box */}
        <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          {inspector.kind === "region" ? (
            <>
              <div className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                Selected region
              </div>
              <h2 className="mt-0.5 text-sm font-semibold text-cd-text">
                {inspector.region.name}
              </h2>
              <div className="font-mono text-3xs text-cd-muted uppercase">
                {inspector.region.anatomy}
              </div>
              <p className="mt-1.5 text-xs text-cd-muted">
                {inspector.region.description}
              </p>
            </>
          ) : inspector.kind === "tool" ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                  Tool · {inspector.tool.category}
                </span>
                <span className="font-mono text-3xs text-cd-text uppercase">
                  {inspector.tool.status}
                </span>
              </div>
              <h2 className="mt-0.5 text-sm font-semibold text-cd-text">
                {inspector.tool.name}
              </h2>
              <p className="mt-1 text-xs text-cd-muted">
                {inspector.tool.healthDetail}
              </p>
              <div className="mt-2 flex flex-wrap gap-1">
                {inspector.tool.tools.map((sub) => (
                  <span
                    key={sub.name}
                    className="rounded-sm border border-cd-line bg-cd-bg/60 px-1.5 py-0.5 font-mono text-3xs text-cd-text-soft"
                  >
                    {sub.name}
                    {sub.approval ? " · gated" : ""}
                  </span>
                ))}
              </div>
              <div className="mt-2 flex gap-1.5">
                <Link
                  href={inspector.tool.href}
                  className="rounded-md border border-cd-line px-2 py-1 font-mono text-3xs text-cd-text uppercase no-underline hover:border-cd-text"
                >
                  Open
                </Link>
                {inspector.tool.id === "obsidian" ||
                inspector.tool.id === "brain_rag" ? (
                  <button
                    type="button"
                    onClick={() =>
                      void handleTriggerAction(
                        inspector.tool.id === "obsidian"
                          ? "vault_sync"
                          : "brain_compact",
                      )
                    }
                    className="rounded-md border border-cd-line px-2 py-1 font-mono text-3xs text-cd-text uppercase hover:border-cd-text"
                  >
                    {inspector.tool.id === "obsidian"
                      ? "Sync now"
                      : "Compact now"}
                  </button>
                ) : null}
              </div>
            </>
          ) : inspector.kind === "loom" ? (
            <>
              <div className="flex items-center justify-between">
                <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                  Orbit · {inspector.loom.orbitItem.category}
                </span>
                <button
                  type="button"
                  onClick={() => coreRef.current?.closeLoom()}
                  className="text-cd-muted hover:text-cd-text"
                  aria-label="Close orbit branch"
                >
                  <X className="size-3.5" />
                </button>
              </div>
              <h2 className="mt-0.5 text-sm font-semibold text-cd-text">
                {inspector.loom.leafLabel || inspector.loom.orbitItem.title}
              </h2>
              <div className="font-mono text-3xs text-cd-muted">
                {inspector.loom.orbitItem.title} › {inspector.loom.groupLabel}
                {inspector.loom.leafLabel
                  ? ` › ${inspector.loom.leafLabel}`
                  : ""}
              </div>
              <p className="mt-1.5 text-xs text-cd-muted">
                {inspector.loom.orbitItem.description}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Link
                  href={inspector.loom.orbitItem.href}
                  className="rounded-md border border-cd-line px-2 py-1 font-mono text-3xs text-cd-text uppercase no-underline hover:border-cd-text"
                >
                  Open
                </Link>
                {inspector.loom.orbitItem.actionKind ? (
                  <button
                    type="button"
                    onClick={() =>
                      void handleTriggerAction(
                        inspector.loom.orbitItem.actionKind,
                      )
                    }
                    className="rounded-md border border-cd-line px-2 py-1 font-mono text-3xs text-cd-text uppercase hover:border-cd-text"
                  >
                    Re-run
                  </button>
                ) : null}
              </div>
            </>
          ) : (
            <>
              <div className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                Trace event · {inspector.event.eventType}
              </div>
              <h2 className="mt-0.5 text-sm font-semibold text-cd-text">
                {inspector.event.toolName || inspector.event.regionId}
              </h2>
              <p className="mt-1 text-xs text-cd-muted">
                {inspector.event.summary}
              </p>
              {inspector.event.payload ? (
                <pre className="mt-2 max-h-20 overflow-auto rounded-sm bg-cd-bg/80 p-1.5 font-mono text-3xs text-cd-text-soft">
                  {JSON.stringify(inspector.event.payload, null, 2)}
                </pre>
              ) : null}
            </>
          )}
        </section>

        {/* Connected Tools Matrix */}
        <ConnectedToolsPanel
          connectors={snapshot?.tools.connectors ?? []}
          activeToolIds={activeToolIds}
          recentEvents={events}
          selectedToolId={inspector.kind === "tool" ? inspector.tool.id : null}
          onSelectTool={(tool) => {
            setInspector({ kind: "tool", tool });
            coreRef.current?.pulseRegion(tool.regionId, null, 2000);
          }}
        />
      </aside>

      <ExecutionConsole onActivity={onActivity}>
        {/* Glass-box Trace · SSE */}
        <section className="flex min-h-0 flex-1 flex-col rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
              Live activity
            </span>
            <span className="font-mono text-3xs text-cd-faint">
              {events.length} events
            </span>
          </div>
          {activeRuns.map((run) => (
            <div
              key={run.id}
              className="flex justify-between gap-3 py-2 text-xs"
            >
              <span className="truncate">{run.title}</span>
              <button
                type="button"
                onClick={async () => {
                  setCancelError("");
                  try {
                    const res = await fetch(
                      "/api/jarvis/runs/" +
                        encodeURIComponent(run.id) +
                        "/cancel",
                      { method: "POST" },
                    );
                    if (!res.ok) throw Error();
                    await fetchToday(false);
                  } catch {
                    setCancelError("Could not confirm cancellation.");
                  }
                }}
              >
                Stop run
              </button>
            </div>
          ))}
          {cancelError && <p role="alert">{cancelError}</p>}
          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
            {events.length === 0 ? (
              <p className="py-4 text-center font-mono text-2xs text-cd-faint">
                Run a prompt, skill, or vault sync to watch live traces.
              </p>
            ) : (
              events.map((ev) => (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => {
                    setInspector({ kind: "event", event: ev });
                    setMobilePane("right");
                    coreRef.current?.pulseRegion(ev.regionId, null, 2000);
                  }}
                  className={cn(
                    "grid w-full grid-cols-[54px_1fr] gap-2 border-l-2 px-2 py-1.5 text-left transition-colors",
                    ev.status === "error"
                      ? "border-cd-bad bg-cd-bad/10"
                      : ev.status === "running"
                        ? "border-cd-ok bg-cd-ok/10"
                        : ev.status === "pending_approval"
                          ? "border-cd-warn bg-cd-warn/10"
                          : "border-cd-text bg-cd-surface-2/60 hover:bg-cd-surface-2",
                  )}
                >
                  <span className="font-mono text-3xs text-cd-muted">
                    {ev.latencyMs != null
                      ? `${(ev.latencyMs / 1000).toFixed(1)}s`
                      : formatIstTime(ev.createdAt) || "live"}
                  </span>
                  <span className="min-w-0">
                    <em className="block truncate font-mono text-3xs text-cd-muted uppercase not-italic">
                      {ev.eventType}
                      {ev.toolName ? ` · ${ev.toolName}` : ` · ${ev.regionId}`}
                    </em>
                    <span className="block truncate text-xs text-cd-text">
                      {ev.summary}
                    </span>
                  </span>
                </button>
              ))
            )}
            <div ref={traceEndRef} />
          </div>
        </section>
      </ExecutionConsole>
      {/* Bottom Center Command Dock */}
      <div className="ja-dock pointer-events-none absolute inset-x-3 bottom-4 z-20 flex flex-col items-center gap-2 lg:right-84 lg:left-71">
        {voice.voiceState !== "idle" || voice.error ? (
          <div className="pointer-events-auto w-full max-w-150">
            <VoiceStagePanel
              compact
              voiceState={voice.voiceState}
              bars={voice.bars}
              interimTranscript={voice.interimTranscript}
              lastTranscript={voice.lastTranscript}
              error={voice.error}
              speakEnabled={voice.speakEnabled}
              liveMode={voice.liveMode}
              pausePhase={voice.pausePhase}
              voiceEngineLabel={voice.voiceEngineLabel}
              liveActionLabel={(() => {
                const run = liveChat;
                const latest =
                  run &&
                  events
                    .slice()
                    .reverse()
                    .find((event) => event.runId === run.id);
                if (!latest) return null;
                return latest.eventType === "tool_start" && latest.toolName
                  ? `Running ${latest.toolName}`
                  : latest.summary || null;
              })()}
              autoSendCapMs={voice.autoSendCapMs}
              captionStatus={voice.captionStatus}
              usingServerTranscription={voice.usingServerTranscription}
              lastEndpointReason={voice.lastEndpointReason}
              onToggleSpeak={() => voice.setSpeakEnabled((s) => !s)}
              onToggleLiveMode={() => voice.setLiveMode((m) => !m)}
              onToggleListening={toggleVoice}
              onSendNow={voice.stopListeningAndSend}
              onStopPlayback={voice.stopPlayback}
              onStopAll={voice.stopLocal}
              canRetryAudio={voice.canRetryAudio}
              onRetryAudio={voice.retryLastAudio}
              onEditTranscript={voice.editAndResendTranscript}
            />
          </div>
        ) : null}

        {(() => {
          const liveText = liveChat?.id
            ? streamingReplies[liveChat.id]
            : undefined;
          if (!liveText || (!turning && voice.voiceState !== "thinking")) {
            return null;
          }
          return (
            <div className="pointer-events-auto w-full max-w-150 rounded-xl border border-cd-line bg-cd-surface/90 p-3 text-xs text-cd-text backdrop-blur-md">
              <JarvisMarkdown content={liveText} compact />
            </div>
          );
        })()}

        {lastReply ? (
          <div className="pointer-events-auto w-full max-w-150 rounded-xl border border-cd-line-strong bg-cd-surface/90 p-3 text-xs backdrop-blur-md">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                {lastReply.model}
                {lastReply.agents?.length
                  ? ` · ${lastReply.agents.join("+")}`
                  : ""}{" "}
                · {lastReply.regions.join(" → ")}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSaveDialogOpen(true)}
                  className="font-mono text-3xs text-cd-muted underline-offset-2 hover:text-cd-text hover:underline"
                >
                  Save to Obsidian
                </button>
                <Link
                  href="/chat"
                  className="font-mono text-3xs text-cd-text no-underline underline-offset-2 hover:underline"
                >
                  Open Chat
                </Link>
                <button
                  type="button"
                  onClick={() => setLastReply(null)}
                  className="text-cd-muted hover:text-cd-text"
                  aria-label="Dismiss reply"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            </div>
            <div className="max-h-56 overflow-y-auto text-cd-text">
              <JarvisMarkdown content={lastReply.reply} compact />
              <RequestActions
                key={lastReply.reply}
                text={lastReply.reply}
                busy={turning}
                latest
                send={handleTurn}
              />
            </div>
            {lastReply.clarificationOptions &&
            lastReply.clarificationOptions.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {lastReply.clarificationOptions.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    disabled={turning}
                    onClick={() => void handleTurn(opt)}
                    className="rounded-full border border-cd-line-strong bg-cd-bg/80 px-2.5 py-1 text-left font-mono text-3xs text-cd-text transition-colors hover:border-cd-text hover:bg-cd-btn-bg hover:text-cd-btn-ink disabled:opacity-50"
                  >
                    {opt}
                  </button>
                ))}
              </div>
            ) : null}
            <TurnActionCards
              proposals={lastReply.proposals}
              resolvedStatuses={decidedProposals}
              browserChoice={lastReply.browserChoice}
              browserLaunched={lastReply.browserLaunched}
              notesSaved={lastReply.notesSaved}
              skillSuggestion={
                lastReply.skillSuggestion ??
                (lastReply.runId ? skillSuggestions[lastReply.runId] : null)
              }
              jobListings={lastReply.jobListings}
              mediaAction={lastReply.mediaAction}
              onPrompt={(prompt) => void handleTurn(prompt)}
              onStateUpdated={() => void fetchToday(false)}
            />
            <SaveToObsidianDialog
              open={saveDialogOpen}
              content={lastReply.reply}
              onClose={() => setSaveDialogOpen(false)}
              onSaved={(saved) => {
                setLastReply((prev) =>
                  prev
                    ? {
                        ...prev,
                        notesSaved: [
                          ...(prev.notesSaved ?? []),
                          {
                            relativePath: saved.relativePath,
                            projectLink: saved.projectTitle
                              ? { projectTitle: saved.projectTitle }
                              : null,
                          },
                        ],
                      }
                    : prev,
                );
                void fetchToday(false);
              }}
            />
          </div>
        ) : null}

        <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2">
          <AgentModelBar
            compact
            agentId={agentId}
            onAgentChange={setAgentId}
            modelValue={modelValue}
            onModelChange={setModelValue}
          />
        </div>

        <div className="pointer-events-auto flex max-w-full flex-wrap justify-center gap-1.5 max-sm:flex-nowrap max-sm:justify-start max-sm:overflow-x-auto max-sm:px-1">
          {QUICK_PROMPTS.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => void handleTurn(q)}
              className="shrink-0 rounded-full border border-cd-line bg-cd-surface/80 px-2.5 py-1 font-mono text-3xs tracking-wider text-cd-text uppercase backdrop-blur-md transition-colors hover:border-cd-text"
            >
              {q.length > 28 ? `${q.slice(0, 26)}…` : q}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleTurn(promptInput);
          }}
          className="pointer-events-auto flex w-full max-w-150 gap-2"
        >
          <button
            type="button"
            onClick={toggleVoice}
            title="Click Orb or Mic to speak with JARVIS"
            aria-label="Speak with JARVIS"
            className={cn(
              "inline-flex shrink-0 items-center justify-center rounded-xl border px-3 py-2.5 backdrop-blur-md transition-colors",
              voice.voiceState === "listening"
                ? "border-cd-text bg-cd-btn-bg text-cd-btn-ink"
                : "border-cd-line bg-cd-surface/85 text-cd-text hover:border-cd-text",
            )}
          >
            {voice.voiceState === "listening" ? (
              <MicOff className="size-3.5" aria-hidden="true" />
            ) : (
              <Mic className="size-3.5" aria-hidden="true" />
            )}
          </button>
          <input
            type="text"
            value={promptInput}
            onChange={(e) => setPromptInput(e.target.value)}
            placeholder="Click the Orb to speak, or ask JARVIS…"
            autoComplete="off"
            className="min-w-0 flex-1 rounded-xl border border-cd-line bg-cd-surface/85 px-3.5 py-2.5 font-mono text-xs text-cd-text backdrop-blur-md outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          {turning || voice.voiceState === "thinking" ? (
            <button
              type="button"
              onClick={stopExecution}
              title="Stop this conversation turn (Esc)"
              className="inline-flex items-center gap-1.5 rounded-xl border border-cd-text bg-cd-surface px-4 py-2.5 text-xs font-semibold text-cd-text transition-colors hover:bg-cd-btn-bg hover:text-cd-btn-ink"
            >
              <Square className="size-3.5 fill-current" aria-hidden="true" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="submit"
              disabled={!promptInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-cd-btn-bg px-4 py-2.5 text-xs font-semibold text-cd-btn-ink transition-colors hover:bg-cd-btn-bg-hover disabled:opacity-50"
            >
              <Send className="size-3.5" aria-hidden="true" />
              <span>Think</span>
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
