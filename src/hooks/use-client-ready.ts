import { useSyncExternalStore } from "react";

const emptySubscribe = () => () => {};

/** True on the client after hydration (no effect + setState). */
export function useClientReady(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
}
