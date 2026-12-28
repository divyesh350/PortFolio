"use client";

/**
 * @file providers.tsx
 * @description Shared TanStack QueryClientProvider and singleton scoped SSE
 *              journal subscriber with exponential backoff, gap snapshots,
 *              and logout/account-switch teardown for all JARVIS OS routes.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import { registerClientResetListener } from "@/lib/jarvis/client-reset";
import {
  buildReplayEventsUrl,
  createEventStreamState,
  reduceJournalEvent,
} from "@/lib/jarvis/event-client";
import { jarvisKeys } from "@/lib/jarvis/query-keys";
import { useEffect, useState, type ReactNode } from "react";

const STREAM_EVENTS = [
  "task.created",
  "task.updated",
  "task.completed",
  "task.failed",
  "task.cancelled",
  "approval.required",
  "input.required",
  "snapshot.required",
] as const;

export function JarvisProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            retry: false,
            refetchOnWindowFocus: true,
          },
        },
      }),
  );

  const pathname = usePathname();
  const enabled =
    /^\/(today|tasks|chat|agents|career|mail|life-os|obsidian|brain|artifacts|browser|skills|settings)(?:\/|$)/.test(
      pathname ?? "",
    );

  useEffect(() => {
    if (!enabled) {
      return;
    }
    if (typeof EventSource === "undefined") return;

    let state = createEventStreamState();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let source: EventSource | null = null;
    let disposed = false;
    let attempt = 0;

    function refreshAll() {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        void queryClient.invalidateQueries({ queryKey: jarvisKeys.tasks() });
        void queryClient.invalidateQueries({ queryKey: jarvisKeys.agents() });
        void queryClient.invalidateQueries({ queryKey: jarvisKeys.today() });
      }, 150);
    }

    function receive(e: Event) {
      if (!(e instanceof MessageEvent)) return;
      try {
        const parsed = JSON.parse(e.data) as unknown;
        const next = reduceJournalEvent(state, parsed);
        state = next.state;
        if (next.state.needsSnapshot) {
          state = createEventStreamState();
          refreshAll();
          return;
        }
        if (next.accepted) refreshAll();
      } catch {
        refreshAll();
      }
    }

    function closeSource() {
      if (source) {
        source.close();
        source = null;
      }
    }

    function connect() {
      if (disposed) return;
      closeSource();
      const after = state.lastSeq;
      source = new EventSource(buildReplayEventsUrl(after) + "&follow=true");
      source.onopen = () => {
        attempt = 0;
      };
      for (const evt of STREAM_EVENTS) {
        source.addEventListener(evt, receive);
      }
      source.onerror = () => {
        closeSource();
        if (disposed) return;
        const base = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
        const jitter = Math.floor(Math.random() * 400);
        attempt += 1;
        reconnectTimer = setTimeout(connect, base + jitter);
      };
    }

    connect();

    function teardown() {
      disposed = true;
      closeSource();
      clearTimeout(timer);
      clearTimeout(reconnectTimer);
      queryClient.clear();
    }

    const unregisterReset = registerClientResetListener(teardown);
    window.addEventListener("pagehide", teardown);
    function restore(e: PageTransitionEvent) {
      if (e.persisted) window.location.reload();
    }
    window.addEventListener("pageshow", restore);

    return () => {
      unregisterReset();
      window.removeEventListener("pagehide", teardown);
      window.removeEventListener("pageshow", restore);
      teardown();
    };
  }, [enabled, queryClient]);

  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}
