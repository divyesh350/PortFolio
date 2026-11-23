import { useEffect, useState } from "react";

import { useClientReady } from "@/hooks/use-client-ready";

/** After mount + paint so GSAP inline styles do not break React hydration. */
export function useGsapReady(): boolean {
  const clientReady = useClientReady();
  const [gsapReady, setGsapReady] = useState(false);

  useEffect(() => {
    if (!clientReady) {
      setGsapReady(false);
      return;
    }

    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setGsapReady(true));
    });

    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
      setGsapReady(false);
    };
  }, [clientReady]);

  return gsapReady;
}