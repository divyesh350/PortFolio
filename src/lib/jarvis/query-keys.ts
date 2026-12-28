/**
 * @file query-keys.ts
 * @description Canonical TanStack Query keys for JARVIS OS resources.
 */

export const jarvisKeys = {
  all: ["jarvis"] as const,
  today: () => ["jarvis", "today"] as const,
  tasks: (filter?: string | null) =>
    filter
      ? (["jarvis", "tasks", filter] as const)
      : (["jarvis", "tasks"] as const),
  research: (conversationId?: string | null) =>
    ["jarvis", "tasks", "research", conversationId ?? null] as const,
  agents: () => ["jarvis", "agents"] as const,
  proposals: () => ["jarvis", "proposals"] as const,
  memoryStats: () => ["jarvis", "memory", "stats"] as const,
};
