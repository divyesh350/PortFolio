"use client";

/**
 * @file providers.tsx
 * @description Shared TanStack QueryClientProvider for all JARVIS OS routes.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import {
  buildReplayEventsUrl,
  createEventStreamState,
  reduceJournalEvent,
} from "@/lib/jarvis/event-client";
import { useEffect, useState, type ReactNode } from "react";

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
  const enabled = /^\/(today|tasks|chat|agents)(?:\/|$)/.test(pathname ?? "");
  useEffect(() => {
    if (!enabled) {
      queryClient.clear();
      return;
    }
    if (typeof EventSource === "undefined") return;
    let state = createEventStreamState();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const source = new EventSource(buildReplayEventsUrl(0) + "&follow=true");
    function refresh() {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        void queryClient.invalidateQueries({ queryKey: ["jarvis", "tasks"] });
      }, 150);
    }
    function receive(e: Event) {
      if (!(e instanceof MessageEvent)) return;
      try {
        const next = reduceJournalEvent(state, JSON.parse(e.data));
        state = next.state;
        if (next.accepted) refresh();
      } catch {
        refresh();
      }
    }
    for (const event of [
      "task.created",
      "task.updated",
      "task.completed",
      "task.failed",
      "task.cancelled",
      "snapshot.required",
    ])
      source.addEventListener(event, receive);
    function close() {
      source.close();
      clearTimeout(timer);
      queryClient.clear();
    }
    window.addEventListener("pagehide", close);
    function restore(e: PageTransitionEvent) {
      if (e.persisted) window.location.reload();
    }
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("pagehide", close);
      window.removeEventListener("pageshow", restore);
      close();
    };
  }, [enabled, queryClient]);

  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}
