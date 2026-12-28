/**
 * @file client-reset.ts
 * @description Coordinates tearing down SSE streams, TanStack Query caches,
 *              and ephemeral Zustand UI state on logout or account switch.
 */

import { useJarvisUiStore } from "@/stores/jarvis-ui";

type ResetListener = () => void;

const listeners = new Set<ResetListener>();

export function registerClientResetListener(fn: ResetListener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function resetJarvisClientState(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Never block logout redirect if a listener fails.
    }
  }
  useJarvisUiStore.getState().resetOnAccountSwitch();
}
