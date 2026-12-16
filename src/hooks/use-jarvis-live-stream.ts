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
import type {
  ExecutionRunDto,
  SkillSuggestionDto,
  ToolCallEventDto,
} from "@/components/jarvis/types";

export interface TelemetryFrame {
  kind: "event" | "run_status" | "token" | "skill_suggestion";
  event?: ToolCallEventDto;
  run: ExecutionRunDto;
  runId?: string;
  sessionId?: string | null;
  delta?: string;
  index?: number;
  isFinal?: boolean;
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
  model?: string;
  regionId?: string;
  run?: ExecutionRunDto;
}

export interface SkillSuggestionFrame {
  kind: "skill_suggestion";
  runId?: string;
  sessionId?: string | null;
  skillSuggestion?: SkillSuggestionDto | null;
}

type SignalListener = (event: ToolCallEventDto) => void;
type TokenListener = (frame: TokenFrame) => void;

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
  const [connected, setConnected] = useState(false);
  const listenersRef = useRef<Set<SignalListener>>(new Set());
  const tokenListenersRef = useRef<Set<TokenListener>>(new Set());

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

  const clearStreamingReply = useCallback((key: string) => {
    if (!key) return;
    setStreamingReplies((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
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

    const connect = () => {
      if (closed) return;
      source = new EventSource("/api/jarvis/events/stream");

      source.addEventListener("open", () => {
        if (!closed) setConnected(true);
      });

      source.addEventListener("snapshot", (msg: MessageEvent) => {
        if (closed) return;
        try {
          const data = JSON.parse(msg.data) as {
            activeRuns?: ExecutionRunDto[];
            recentEvents?: ToolCallEventDto[];
          };
          if (Array.isArray(data.activeRuns)) {
            setActiveRuns(data.activeRuns);
          }
          if (
            Array.isArray(data.recentEvents) &&
            data.recentEvents.length > 0
          ) {
            setEvents((prev) => {
              const merged = [...prev];
              const seen = new Set(merged.map((e) => e.id));
              for (const ev of data.recentEvents ?? []) {
                if (!seen.has(ev.id)) {
                  merged.push(ev);
                  seen.add(ev.id);
                }
              }
              return merged.slice(-80);
            });
          }
        } catch {
          // Ignore malformed snapshot frame
        }
      });

      const handleTokenFrame = (frame: TokenFrame) => {
        if (closed) return;
        const streamKey = frame.sessionId || frame.runId;
        if (streamKey && frame.delta) {
          setStreamingReplies((prev) => ({
            ...prev,
            [streamKey]: `${prev[streamKey] ?? ""}${frame.delta}`,
          }));
        }
        for (const cb of tokenListenersRef.current) {
          cb(frame);
        }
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
          if (frame.run) {
            setActiveRuns((prev) => {
              const filtered = prev.filter((r) => r.id !== frame.run.id);
              return frame.run.status === "running"
                ? [frame.run, ...filtered]
                : filtered;
            });
          }
          if (frame.kind === "event" && frame.event) {
            const ev = frame.event;
            setEvents((prev) => {
              if (prev.some((item) => item.id === ev.id)) return prev;
              return [...prev, ev].slice(-80);
            });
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
        source?.close();
        source = null;
        if (!closed) {
          retryTimer = window.setTimeout(connect, 3500);
        }
      };
    };

    connect();

    return () => {
      closed = true;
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
    connected,
    activeToolIds,
    activeOrbitIds,
    subscribeSignals,
    subscribeTokens,
    clearStreamingReply,
    seedSnapshot,
    pushLocalEvent,
  };
}
