"use client";

import { useCallback, useState, type MutableRefObject } from "react";
import type { AgentTaskItem } from "@/components/jarvis/shared/agent-activity-card";

export function useChatBackground(
  activeSessionRef: MutableRefObject<string | null>,
) {
  const [backgroundTasks, setBackgroundTasks] = useState<AgentTaskItem[]>([]);

  const refreshBackgroundTasks = useCallback(
    async (sid?: string | null) => {
      const target = sid ?? activeSessionRef.current;
      try {
        const qs = target ? `?sessionId=${encodeURIComponent(target)}` : "";
        const res = await fetch(`/api/jarvis/background${qs}`, {
          cache: "no-store",
        });
        if (res.ok) {
          const rows = (await res.json()) as AgentTaskItem[];
          if (Array.isArray(rows)) setBackgroundTasks(rows);
        }
      } catch {
        // Keep last state on transient error.
      }
    },
    [activeSessionRef],
  );

  const cancelBackgroundTask = async (
    taskId: string,
    activeSessionId: string | null,
  ) => {
    const res = await fetch(
      `/api/jarvis/background/${encodeURIComponent(taskId)}/cancel`,
      { method: "POST" },
    );
    if (res.ok || res.status === 409) {
      void refreshBackgroundTasks(activeSessionId);
    }
  };

  return {
    backgroundTasks,
    setBackgroundTasks,
    refreshBackgroundTasks,
    cancelBackgroundTask,
  };
}
