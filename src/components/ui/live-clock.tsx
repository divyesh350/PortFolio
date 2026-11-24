"use client";

import { useEffect, useState } from "react";

interface LiveClockProps {
  timeZone: string;
}

export function LiveClock({ timeZone }: LiveClockProps) {
  const [clock, setClock] = useState("--:--");

  useEffect(() => {
    function tick() {
      try {
        setClock(
          new Intl.DateTimeFormat("en-GB", {
            hour: "2-digit",
            minute: "2-digit",
            timeZone,
          }).format(new Date()),
        );
      } catch {
        setClock("--:--");
      }
    }

    tick();
    const interval = window.setInterval(tick, 20000);
    return () => window.clearInterval(interval);
  }, [timeZone]);

  return <span suppressHydrationWarning>{clock}</span>;
}
