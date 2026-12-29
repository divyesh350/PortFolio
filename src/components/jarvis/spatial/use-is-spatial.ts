"use client";

/**
 * @file use-is-spatial.ts
 * @description Reads whether the active presentation wrapper mounted by
 *              `src/app/(jarvis)/layout.tsx` is `.jarvis-spatial`.
 *              Used during FE-02–FE-05 migration only; never affects data or auth.
 */

import { useSyncExternalStore } from "react";

function subscribe(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-shell"],
  });
  return () => observer.disconnect();
}

function getSnapshot(): boolean {
  if (typeof document === "undefined") return false;
  return document.getElementById("jarvis-spatial-root") !== null;
}

function getServerSnapshot(): boolean {
  return false;
}

export function useIsSpatial(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
