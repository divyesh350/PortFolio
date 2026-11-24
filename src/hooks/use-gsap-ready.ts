import { useSyncExternalStore } from "react";

import { useClientReady } from "@/hooks/use-client-ready";

let gsapPaintReady = false;
const listeners = new Set<() => void>();

function notifyGsapReady() {
  listeners.forEach((listener) => listener());
}

function scheduleGsapPaintReady() {
  if (gsapPaintReady || typeof window === "undefined") {
    return;
  }

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      gsapPaintReady = true;
      notifyGsapReady();
    });
  });
}

/** After mount + two frames so GSAP does not break React hydration. */
export function useGsapReady(): boolean {
  const clientReady = useClientReady();

  return useSyncExternalStore(
    (onStoreChange) => {
      if (!clientReady) {
        return () => {};
      }

      scheduleGsapPaintReady();
      listeners.add(onStoreChange);
      return () => listeners.delete(onStoreChange);
    },
    () => clientReady && gsapPaintReady,
    () => false,
  );
}
