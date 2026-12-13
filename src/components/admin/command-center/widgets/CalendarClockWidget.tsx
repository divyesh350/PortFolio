"use client";

import { useEffect, useState } from "react";
import { WidgetShell } from "./MicroAppsWidget";

export function CalendarClockWidget({ zones }: { zones: string[] }) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <WidgetShell title="Clocks & Agenda">
      <ul className="space-y-2 font-mono text-sm text-ink tabular-nums">
        {zones.slice(0, 4).map((zone) => (
          <li
            key={zone}
            className="flex justify-between border-b border-line pb-1"
          >
            <span className="text-ink-soft">{zone.split("/").pop()}</span>
            <span>
              {now.toLocaleTimeString("en-IN", {
                timeZone: zone,
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              })}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-xs text-ink-soft">
        Connect Google Calendar in Settings for live agenda.
      </p>
    </WidgetShell>
  );
}
