import { splitModelSelection } from "@/components/jarvis/agent-model-bar";
import { type NeuralCoreHandle } from "@/components/jarvis/today/neural-core-canvas";
import type {
  BrainRegionId,
  BrowserChoiceDto,
  BrowserLaunchedDto,
  JobApplicationDto,
  MediaActionDto,
  MediaStateDto,
  ProactiveNotificationDto,
  SavedNoteDto,
  SkillSuggestionDto,
  TodaySnapshotDto,
  TurnProposalDto,
} from "@/components/jarvis/types";
import {
  batchDecideProposals,
  decideProposalRequest,
} from "@/lib/proposal-decide";
import { useJarvisLiveStream } from "@/hooks/use-jarvis-live-stream";
import { useTaskPresence } from "@/hooks/use-task-presence";
import type { FallbackConfig } from "@/lib/voice-provider";
import { useJarvisVoice } from "@/hooks/use-jarvis-voice";
import { DEFAULT_LIVE_CALL_CONFIG } from "@/lib/voice-provider";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  collectBrainActivity,
  type BrainActivityTag,
} from "./brain-activity-tags";
import {
  DEFAULT_REGION,
  formatClock,
  InspectorState,
  type DailyPlan,
} from "./today-model";

export function useTodayWorkspace() {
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
  const [todayError, setTodayError] = useState("");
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
    profile: {} as Partial<FallbackConfig>,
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
    backgroundVersion,
    swarmVersion,
    subscribeBackground,
  } = useJarvisLiveStream();

  const [dailyPlan, setDailyPlan] = useState<DailyPlan | null>(null);
  const briefingSeq = useRef(0);
  const refreshBriefing = useCallback(async (signal?: AbortSignal) => {
    const seq = ++briefingSeq.current;
    try {
      const res = await fetch("/api/jarvis/proactive/notifications?limit=5", {
        cache: "no-store",
        signal,
      });
      if (!res.ok) throw Error();
      const data = (await res.json()) as {
        notifications?: ProactiveNotificationDto[];
        briefing?: DailyPlan;
      };
      if (seq !== briefingSeq.current) return;
      setDailyPlan(data.briefing ?? null);
      if (Array.isArray(data.notifications))
        setProactiveItems(data.notifications);
    } catch {
      if (!signal?.aborted && seq === briefingSeq.current) setDailyPlan(null);
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => {
      if (!document.hidden) void refreshBriefing(controller.signal);
    };
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refreshBriefing]);

  const fetchToday = useCallback(
    async (seedTelemetry = false) => {
      try {
        const res = await fetch("/api/jarvis/today", { cache: "no-store" });
        if (!res.ok) {
          setTodayError("Today snapshot is unavailable. Retry in a moment.");
          return;
        }
        const data = (await res.json()) as TodaySnapshotDto;
        setTodayError("");
        setSnapshot(data);
        void refreshBriefing();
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
        setTodayError("Today snapshot is unavailable. Retry in a moment.");
      } finally {
        setLoading(false);
      }
    },
    [seedSnapshot, refreshBriefing],
  );

  useEffect(() => {
    let active = true;
    fetch("/api/jarvis/today", { cache: "no-store" })
      .then((res) =>
        res.ok ? (res.json() as Promise<TodaySnapshotDto>) : null,
      )
      .then((data) => {
        if (!active) return;
        if (!data) {
          setTodayError("Today snapshot is unavailable. Retry in a moment.");
          return;
        }
        setTodayError("");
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
        if (active)
          setTodayError("Today snapshot is unavailable. Retry in a moment.");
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
            voiceFallbackConfig?: Partial<FallbackConfig> & {
              speechLocale?: string;
              turnDetection?: { silenceDurationMs?: number };
              liveCall?: typeof DEFAULT_LIVE_CALL_CONFIG;
            };
          } | null,
        ) => {
          if (!s) return;
          const vc = s.voiceFallbackConfig ?? {};
          setVoicePrefs({
            profile: vc,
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
    const skillRequest = prompt.match(/^(?:please\s+)?run\s+(.+)$/i);
    const skillNeedle = skillRequest?.[1]?.trim().toLowerCase();
    const matchedSkill = skillNeedle
      ? snapshot?.skills.find(
          (skill) =>
            skill.slug.toLowerCase() === skillNeedle ||
            skill.name.toLowerCase() === skillNeedle,
        )
      : undefined;
    if (matchedSkill) {
      setPromptInput("");
      await handleRunSkill(matchedSkill.slug);
      return;
    }
    setTurning(true);
    setLastReply(null);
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
      if (!res.ok) throw new Error("Turn failed");
      {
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
      setLastReply({
        reply:
          "Could not confirm this request. Check Activity before retrying.",
        model: "System",
        regions: [],
      });
    } finally {
      if (turnAbortRef.current === ctrl) {
        turnAbortRef.current = null;
        setTurning(false);
      }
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
      if (
        (data as { focusApprove?: boolean }).focusApprove &&
        typeof window !== "undefined"
      ) {
        const focusProposalId = (data as { focusProposalId?: string })
          .focusProposalId;
        window.dispatchEvent(
          new CustomEvent("jarvis:focus-approve", {
            detail: focusProposalId
              ? { proposalId: focusProposalId }
              : undefined,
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
  useTaskPresence(voice, voicePrefs.profile, subscribeBackground);

  useEffect(() => {
    coreRef.current?.setVoiceMode(voice.voiceState);
  }, [voice.voiceState]);

  useEffect(() => {
    if (swarmVersion > 0)
      coreRef.current?.pulseRegion("planner", "router", 1800);
  }, [swarmVersion]);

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
      const res = await batchDecideProposals(ids, "approve");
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

  const [skillResult, setSkillResult] = useState<{
    title: string;
    text: string;
    running: boolean;
  } | null>(null);
  const closeSkill = () => {
    skillAbortRef.current?.abort();
    setSkillResult(null);
    voice.stopPlayback();
  };
  const handleRunSkill = async (slug: string) => {
    const title =
      snapshot?.skills?.find((sk) => sk.slug === slug)?.name ?? slug;
    setSkillResult({
      title,
      text: "Waiting for the skill result…",
      running: true,
    });
    skillAbortRef.current?.abort();
    const ctrl = new AbortController();
    skillAbortRef.current = ctrl;
    try {
      const response = await fetch(
        `/api/jarvis/skills/${encodeURIComponent(slug)}/run`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: "auto", effort: "medium" }),
          signal: ctrl.signal,
        },
      );
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (ctrl.signal.aborted) return;
      setSkillResult({
        title,
        text: data.cancelled
          ? "Run cancelled."
          : data.output || data.summary || "No output returned.",
        running: false,
      });
      await fetchToday(false);
    } catch (err) {
      if (
        ctrl.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      setSkillResult({
        title,
        text: "Could not load this skill result. Check run history before retrying.",
        running: false,
      });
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
        !document.querySelector(".ja-skill-overlay") &&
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
      const res = await decideProposalRequest(proposalId, action);
      if (res.ok) {
        const { status: nextStatus, success, execution } = await res.json();
        if (typeof nextStatus !== "string")
          throw new Error("Missing approval status");
        if (success === false || execution?.ok === false)
          setDecisionError(
            typeof execution?.error === "string"
              ? execution.error
              : "Approval unconfirmed. Check Activity before retrying.",
          );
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

  const brainActivity = useMemo(
    () =>
      collectBrainActivity({
        events,
        activeRuns,
        skillTitle: skillResult?.title,
        skillRunning: skillResult?.running,
      }),
    [events, activeRuns, skillResult?.title, skillResult?.running],
  );

  const openBrainActivity = useCallback(
    (tag: BrainActivityTag) => {
      if (tag.event) {
        setInspector({ kind: "event", event: tag.event });
        return;
      }
      const latest = [...events]
        .reverse()
        .find((event) => event.runId === tag.run?.id);
      if (latest) setInspector({ kind: "event", event: latest });
    },
    [events],
  );

  const statusText = useMemo(() => {
    const live = brainActivity[0];
    if (live && (turning || skillResult?.running || activeRuns.length > 0)) {
      return `${live.label} · ${live.summary}`;
    }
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
    brainActivity,
    turning,
    skillResult?.running,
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
  const memPct = 0;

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
  return {
    phase,
    workers,
    mobilePane,
    coreRef,
    apps,
    snapshot,
    todayError,
    selectedRegionId,
    activeToolIds,
    activeOrbitIds,
    subscribeSignals,
    setInspector,
    toggleVoice,
    connected,
    activeRuns,
    turning,
    statusText,
    setApps,
    setMobilePane,
    pulse,
    dailyPlan,
    proactiveItems,
    clocks,
    taskPct,
    habitPct,
    budgetPct,
    memPct,
    backgroundVersion,
    swarmVersion,
    memCount,
    currentIstMinutes,
    decisionError,
    decisionBusy,
    handleBatchApproveAll,
    handleDecideProposal,
    gmailSyncing,
    handleSyncGmail,
    handleRunSkill,
    skillResult,
    closeSkill,
    brainActivity,
    openBrainActivity,
    handleTriggerAction,
    routinesWithState,
    handleRunRoutine,
    inspector,
    events,
    onActivity,
    setCancelError,
    fetchToday,
    cancelError,
    traceEndRef,
    voice,
    liveChat,
    streamingReplies,
    lastReply,
    setSaveDialogOpen,
    setLastReply,
    handleTurn,
    decidedProposals,
    skillSuggestions,
    saveDialogOpen,
    agentId,
    setAgentId,
    modelValue,
    setModelValue,
    promptInput,
    setPromptInput,
    stopExecution,
  };
}
export type TodayWorkspace = ReturnType<typeof useTodayWorkspace>;
