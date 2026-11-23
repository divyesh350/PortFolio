import { useEffect, useState } from "react";

/** True after the client has mounted (safe to run ScrollTrigger / DOM pin). */
export function useClientReady(): boolean {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setReady(true);
  }, []);

  return ready;
}