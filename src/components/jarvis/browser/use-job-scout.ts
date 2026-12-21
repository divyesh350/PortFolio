import { useCallback, useEffect, useState } from "react";

export function useJobScout() {
  const [scout, setScout] = useState<{
    enabled: boolean;
    last: string | null;
  } | null>(null);
  const [scoutBusy, setScoutBusy] = useState(false);
  const [scoutError, setScoutError] = useState(false);

  const syncScout = useCallback(async (enabled?: boolean) => {
    setScoutBusy(true);
    try {
      const res = await fetch(
        "/api/browser/jobs/scout" +
          (enabled === undefined ? "" : "?enabled=" + enabled),
        { method: enabled === undefined ? "GET" : "PUT", cache: "no-store" },
      );
      if (!res.ok) throw new Error();
      const state = await res.json();
      if (typeof state.enabled !== "boolean") throw new Error();
      setScout(state);
      setScoutError(false);
    } catch {
      setScoutError(true);
      setScout(null);
    } finally {
      setScoutBusy(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void syncScout();
    });
    return () => {
      active = false;
    };
  }, [syncScout]);
  return { scoutError, scout, scoutBusy, syncScout };
}
