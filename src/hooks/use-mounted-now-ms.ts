/**
 * @file use-mounted-now-ms.ts
 * @description Hydration-safe client timestamp hook backed by `useSyncExternalStore`.
 *              Returns `null` during SSR and initial hydration, then provides live client
 *              millisecond timestamps refreshed every 60 seconds without `useEffect` setState.
 *
 * @responsibilities
 * - Keep SSR and initial client hydration deterministic (`null` server snapshot).
 * - Share a single 60-second timer across subscribers while any consumer is mounted.
 *
 * @dependencies
 * - react: useSyncExternalStore
 *
 * @usedBy
 * - src/components/admin/jarvis/command-chat.tsx
 * - src/components/admin/jarvis/live-call-drawer.tsx
 *
 * @author Divyesh
 * @created 2026-11-26
 */

"use client";

import { useSyncExternalStore } from "react";

let cachedNowMs = typeof window === "undefined" ? 0 : Date.now();
const listeners = new Set<() => void>();
let intervalId: number | null = null;

function notifyListeners() {
  for (const listener of listeners) {
    listener();
  }
}

function subscribeNowMs(callback: () => void): () => void {
  listeners.add(callback);

  if (typeof window !== "undefined") {
    const freshNow = Date.now();
    if (freshNow - cachedNowMs > 5_000) {
      cachedNowMs = freshNow;
      queueMicrotask(callback);
    }
    if (intervalId === null) {
      intervalId = window.setInterval(() => {
        cachedNowMs = Date.now();
        notifyListeners();
      }, 60_000);
    }
  }

  return () => {
    listeners.delete(callback);
    if (
      listeners.size === 0 &&
      intervalId !== null &&
      typeof window !== "undefined"
    ) {
      window.clearInterval(intervalId);
      intervalId = null;
    }
  };
}

function getClientNowMs(): number {
  return cachedNowMs;
}

function getServerNowMs(): null {
  return null;
}

/**
 * Returns `null` during SSR/hydration and a live client `Date.now()` timestamp after mount.
 */
export function useMountedNowMs(): number | null {
  return useSyncExternalStore(subscribeNowMs, getClientNowMs, getServerNowMs);
}
