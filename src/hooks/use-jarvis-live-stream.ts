/**
 * @file use-jarvis-live-stream.ts
 * @description Subscribes to `/api/jarvis/events/stream` SSE for real-time tool runs,
 *              Neural Core canvas animations, and Glass-box trace updates.
 *
 * @author Divyesh
 * @created 2026-12-15
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { JarvisEventCursor } from "./jarvis-event-cursor";
import type {
  ExecutionRunDto,
  SkillSuggestionDto,
  ToolCallEventDto,
} from "@/components/jarvis/types";

export interface TelemetryFrame {
  kind:
    | "event"
    | "run_status"
    | "token"
    | "skill_suggestion"
    | "background_update"
    | "swarm_update";
  event?: ToolCallEventDto;
  run: ExecutionRunDto;
  runId?: string;
  sessionId?: string | null;
  delta?: string;
  index?: number;
  isFinal?: boolean;
  streamed?: boolean;
  model?: string;
  regionId?: string;
}

export interface TokenFrame {
  kind: "token";
  runId: string;
  sessionId?: string | null;
  delta: string;
  index: number;
  isFinal?: boolean;
  streamed?: boolean;
  model?: string;
  regionId?: string;
  run?: ExecutionRunDto;
}

export interface BackgroundUpdateFrame {
  kind: "background_update";
  taskId: string;
  sessionId?: string | null;
  title?: string;
  state: string;
}

export interface SwarmUpdateFrame {
  kind: "swarm_update";
  swarmId: string;
  sessionId?: string | null;
  status: string;
}

export interface SkillSuggestionFrame {
  kind: "skill_suggestion";
  runId?: string;
  sessionId?: string | null;
  skillSuggestion?: SkillSuggestionDto | null;
}

interface ReplayPage {
  events: ToolCallEventDto[];
  nextSequence: number;
  hasMore: boolean;
}

function mergeEvents(
  previous: ToolCallEventDto[],
  incoming: ToolCallEventDto[],
) {
  const unique = new Map(previous.map((event) => [event.id, event]));
  for (const event of incoming) unique.set(event.id, event);
  return [...unique.values()]
    .sort(
      (a, b) =>
        (a.createdAt ?? "").localeCompare(b.createdAt ?? "") ||
        a.runId.localeCompare(b.runId) ||
        a.sequence - b.sequence,
    )
    .slice(-80);
}

type SignalListener = (event: ToolCallEventDto) => void;
type TokenListener = (frame: TokenFrame) => void;
type BackgroundListener = (frame: BackgroundUpdateFrame) => void;

export function applyTokenFrame(
  current: Record<string, string>,
  seenIndices: Map<string, Set<number>>,
  frame: TokenFrame,
): Record<string, string> {
  if (!frame.runId || !frame.delta) return current;
  let seen = seenIndices.get(frame.runId);
  if (!seen) {
    seen = new Set<number>();
    seenIndices.set(frame.runId, seen);
  }
  const idx = typeof frame.index === "number" ? frame.index : -1;
  if (idx >= 0) {
    if (seen.has(idx)) return current;
    seen.add(idx);
  }
  const runKey = frame.runId;
  const sessionRunKey = frame.sessionId
    ? `${frame.sessionId}::${frame.runId}`
    : runKey;
  const prevRun = current[runKey] ?? "";
  // Non-streamed final frames replace atomically instead of concatenating onto stale text.
  const nextVal =
    frame.streamed === false && frame.isFinal
      ? frame.delta
      : `${prevRun}${frame.delta}`;
  return {
    ...current,
    [runKey]: nextVal,
    [sessionRunKey]: nextVal,
    ...(frame.sessionId ? { [frame.sessionId]: nextVal } : {}),
  };
}

export function useJarvisLiveStream(
  initialActiveRuns: ExecutionRunDto[] = [],
  initialEvents: ToolCallEventDto[] = [],
) {
  const [activeRuns, setActiveRuns] =
    useState<ExecutionRunDto[]>(initialActiveRuns);
  const [events, setEvents] = useState<ToolCallEventDto[]>(initialEvents);
  const [streamingReplies, setStreamingReplies] = useState<
    Record<string, string>
  >({});
  const [skillSuggestions, setSkillSuggestions] = useState<
    Record<string, SkillSuggestionDto>
  >({});
  const [backgroundVersion, setBackgroundVersion] = useState(0);
  const [swarmVersion, setSwarmVersion] = useState(0);
  const [connected, setConnected] = useState(false);
  const listenersRef = useRef<Set<SignalListener>>(new Set());
  const tokenListenersRef = useRef<Set<TokenListener>>(new Set());
  const backgroundListenersRef = useRef<Set<BackgroundListener>>(new Set());
  const seenTokenIndicesRef = useRef<Map<string, Set<number>>>(new Map());

  const subscribeSignals = useCallback((listener: SignalListener) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const subscribeTokens = useCallback((listener: TokenListener) => {
    tokenListenersRef.current.add(listener);
    return () => {
      tokenListenersRef.current.delete(listener);
    };
  }, []);

  const subscribeBackground = useCallback((listener: BackgroundListener) => {
    backgroundListenersRef.current.add(listener);
    return () => {
      backgroundListenersRef.current.delete(listener);
    };
  }, []);

  const clearStreamingReply = useCallback((key: string) => {
    if (!key) return;
    seenTokenIndicesRef.current.delete(key);
    setStreamingReplies((prev) => {
      let changed = false;
      const next = { ...prev };
      if (key in next) {
        delete next[key];
        changed = true;
      }
      const prefix = `${key}::`;
      for (const k of Object.keys(next)) {
        if (k.startsWith(prefix) || k.endsWith(`::${key}`)) {
          delete next[k];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const seedSnapshot = useCallback(
    (runs: ExecutionRunDto[], evs: ToolCallEventDto[]) => {
      setActiveRuns(runs);
      setEvents(evs.slice(-80));
    },
    [],
  );

  const pushLocalEvent = useCallback((ev: ToolCallEventDto) => {
    setEvents((prev) => {
      if (prev.some((item) => item.id === ev.id)) return prev;
      return [...prev, ev].slice(-80);
    });
    for (const cb of listenersRef.current) {
      cb(ev);
    }
  }, []);

  useEffect(() => {
    let closed = false;
    let source: EventSource | null = null;
    let retryTimer: number | null = null;

    const running = new Set<string>();
    const terminal = new Set<string>();
    const sequences = new Map<string, JarvisEventCursor>();
    const pendingRecovery = new Map<string, number>();

    const remember = (event: ToolCallEventDto) => {
      let cursor = sequences.get(event.runId);
      if (!cursor) {
        cursor = new JarvisEventCursor();
        sequences.set(event.runId, cursor);
      }
      return cursor.receive(event.sequence);
    };

    const recover = async (runId: string, signal: AbortSignal) => {
      let cursor = pendingRecovery.get(runId) ?? 0;
      while (!signal.aborted) {
        const response = await fetch(
          `/api/jarvis/runs/${encodeURIComponent(runId)}/events?afterSequence=${cursor}`,
          { signal, cache: "no-store" },
        );
        if (!response.ok) throw new Error("Execution event recovery failed");
        const page = (await response.json()) as ReplayPage;
        if (signal.aborted) return;
        setEvents((previous) => mergeEvents(previous, page.events));
        page.events.forEach(remember);
        if (!page.hasMore) {
          pendingRecovery.delete(runId);
          return;
        }
        if (page.nextSequence <= cursor)
          throw new Error("Execution recovery cursor stalled");
        cursor = page.nextSequence;
        pendingRecovery.set(runId, cursor);
      }
    };

    let reconnecting = false;
    let recovery: AbortController | null = null;

    const connect = () => {
      if (closed) return;
      const controller = new AbortController();
      const recoveringRuns = new Set<string>();
      const recoverOnce = async (runId: string) => {
        if (recoveringRuns.has(runId)) return;
        recoveringRuns.add(runId);
        try {
          await recover(runId, controller.signal);
        } catch {
          // Keep the saved cursor for the next event or reconnect.
        } finally {
          recoveringRuns.delete(runId);
        }
      };
      recovery = controller;
      source = new EventSource("/api/jarvis/events/stream");

      let retryAttempt = 0;
      source.addEventListener("open", () => {
        retryAttempt = 0;
        if (!closed) setConnected(true);
      });

      source.addEventListener("snapshot", (msg: MessageEvent) => {
        if (closed) return;
        try {
          const data = JSON.parse(msg.data) as {
            activeRuns?: ExecutionRunDto[];
            recentEvents?: ToolCallEventDto[];
          };
          const runs = data.activeRuns ?? [];
          const recent = data.recentEvents ?? [];
          running.clear();
          for (const run of runs) running.add(run.id);
          setActiveRuns(runs);

          if (reconnecting) {
            for (const runId of new Set([
              ...running,
              ...recent.map((event) => event.runId),
            ])) {
              if (!pendingRecovery.has(runId)) {
                pendingRecovery.set(
                  runId,
                  sequences.get(runId)?.afterSequence ?? 0,
                );
              }
            }
            for (const runId of pendingRecovery.keys()) {
              // Keep the saved cursor if fetch fails so the next reconnect can resume.
              void recoverOnce(runId);
            }
          }
          recent.forEach(remember);
          setEvents((previous) => mergeEvents(previous, recent));
        } catch {
          // Ignore malformed snapshot frame
        }
      });

      const handleTokenFrame = (frame: TokenFrame) => {
        if (closed) return;
        if (frame.runId && frame.delta) {
          setStreamingReplies((prev) =>
            applyTokenFrame(prev, seenTokenIndicesRef.current, frame),
          );
        }
        for (const cb of tokenListenersRef.current) {
          cb(frame);
        }
      };

      const handleBackgroundFrame = (frame: BackgroundUpdateFrame) => {
        if (closed) return;
        setBackgroundVersion((v) => v + 1);
        for (const cb of backgroundListenersRef.current) {
          cb(frame);
        }
      };

      const handleSwarmFrame = (_frame: SwarmUpdateFrame) => {
        if (closed) return;
        setSwarmVersion((v) => v + 1);
      };

      const handleSkillFrame = (frame: SkillSuggestionFrame) => {
        if (closed || !frame.skillSuggestion) return;
        const suggestion = frame.skillSuggestion;
        setSkillSuggestions((prev) => {
          const next = { ...prev };
          if (frame.sessionId) next[frame.sessionId] = suggestion;
          if (frame.runId) next[frame.runId] = suggestion;
          return next;
        });
      };

      source.addEventListener("token", (msg: MessageEvent) => {
        if (closed) return;
        try {
          const frame = JSON.parse(msg.data) as TokenFrame;
          handleTokenFrame(frame);
        } catch {
          // Ignore malformed token frame
        }
      });

      source.addEventListener("skill_suggestion", (msg: MessageEvent) => {
        if (closed) return;
        try {
          handleSkillFrame(JSON.parse(msg.data) as SkillSuggestionFrame);
        } catch {
          // Ignore malformed skill frame
        }
      });

      source.addEventListener("background_update", (msg: MessageEvent) => {
        if (closed) return;
        try {
          handleBackgroundFrame(JSON.parse(msg.data) as BackgroundUpdateFrame);
        } catch {
          // Ignore malformed background frame
        }
      });

      source.addEventListener("swarm_update", (msg: MessageEvent) => {
        if (closed) return;
        try {
          handleSwarmFrame(JSON.parse(msg.data) as SwarmUpdateFrame);
        } catch {
          // Ignore malformed swarm frame
        }
      });

      source.addEventListener("telemetry", (msg: MessageEvent) => {
        if (closed) return;
        try {
          const frame = JSON.parse(msg.data) as TelemetryFrame;
          if (frame.kind === "token") {
            handleTokenFrame(frame as unknown as TokenFrame);
            return;
          }
          if (frame.kind === "skill_suggestion") {
            handleSkillFrame(frame as unknown as SkillSuggestionFrame);
            return;
          }
          if (frame.kind === "swarm_update") {
            handleSwarmFrame(frame as unknown as SwarmUpdateFrame);
            return;
          }
          const event = frame.kind === "event" ? frame.event : undefined;
          if (event && !remember(event)) return;
          if (frame.run && !terminal.has(frame.run.id)) {
            if (frame.run.status === "running") running.add(frame.run.id);
            else {
              running.delete(frame.run.id);
              terminal.add(frame.run.id);
            }
            setActiveRuns((prev) => {
              const filtered = prev.filter((r) => r.id !== frame.run.id);
              return frame.run.status === "running"
                ? [frame.run, ...filtered]
                : filtered;
            });
          }
          if (event) {
            const ev = event;
            const cursor = sequences.get(ev.runId);
            if (cursor?.hasGap) {
              if (!pendingRecovery.has(ev.runId)) {
                pendingRecovery.set(ev.runId, cursor.afterSequence);
              }
              void recoverOnce(ev.runId);
            }
            setEvents((previous) => mergeEvents(previous, [ev]));
            for (const cb of listenersRef.current) {
              cb(ev);
            }
          }
        } catch {
          // Ignore malformed telemetry frame
        }
      });

      source.onerror = () => {
        setConnected(false);
        reconnecting = true;
        controller.abort();
        for (const id of running) {
          if (!pendingRecovery.has(id))
            pendingRecovery.set(id, sequences.get(id)?.afterSequence ?? 0);
        }
        source?.close();
        source = null;
        if (!closed) {
          const base = Math.min(30_000, 1000 * 2 ** Math.min(retryAttempt, 5));
          const jitter = Math.floor(Math.random() * 400);
          retryAttempt += 1;
          retryTimer = window.setTimeout(connect, base + jitter);
        }
      };
    };

    connect();

    return () => {
      closed = true;
      recovery?.abort();
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      source?.close();
    };
  }, []);

  const activeToolIds = new Set<string>();
  const activeOrbitIds = new Set<string>();
  const activeRunIds = new Set(activeRuns.map((r) => r.id));

  for (const ev of events) {
    if (activeRunIds.has(ev.runId) && ev.status === "running") {
      if (ev.toolId) activeToolIds.add(ev.toolId);
      if (ev.orbitId) activeOrbitIds.add(ev.orbitId);
    }
  }

  return {
    activeRuns,
    events,
    streamingReplies,
    skillSuggestions,
    backgroundVersion,
    swarmVersion,
    connected,
    activeToolIds,
    activeOrbitIds,
    subscribeSignals,
    subscribeTokens,
    subscribeBackground,
    clearStreamingReply,
    seedSnapshot,
    pushLocalEvent,
  };
}
