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
  ToolCallEventDto,
} from "@/components/jarvis/types";

export interface TelemetryFrame {
  kind: "event" | "run_status";
  event?: ToolCallEventDto;
  run: ExecutionRunDto;
}

type SignalListener = (event: ToolCallEventDto) => void;

export function useJarvisLiveStream(
  initialActiveRuns: ExecutionRunDto[] = [],
  initialEvents: ToolCallEventDto[] = [],
) {
  const [activeRuns, setActiveRuns] =
    useState<ExecutionRunDto[]>(initialActiveRuns);
  const [events, setEvents] = useState<ToolCallEventDto[]>(initialEvents);
  const [connected, setConnected] = useState(false);
  const listenersRef = useRef<Set<SignalListener>>(new Set());

  const subscribeSignals = useCallback((listener: SignalListener) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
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

      source.addEventListener("telemetry", (msg: MessageEvent) => {
        if (closed) return;
        try {
          const frame = JSON.parse(msg.data) as TelemetryFrame;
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
    connected,
    activeToolIds,
    activeOrbitIds,
    subscribeSignals,
    seedSnapshot,
    pushLocalEvent,
  };
}
