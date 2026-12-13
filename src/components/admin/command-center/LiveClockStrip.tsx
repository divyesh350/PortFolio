"use client";

import { memo, useEffect, useState } from "react";

const CITY_LABELS: Record<string, string> = {
  "Asia/Kolkata": "Bengaluru · IST",
  UTC: "UTC",
  "America/Los_Angeles": "San Francisco · PT",
  "America/New_York": "New York · ET",
  "Europe/London": "London · UK",
};

function labelFor(zone: string) {
  return CITY_LABELS[zone] ?? zone.split("/").pop()?.replace(/_/g, " ") ?? zone;
}

/** Owns the 1s tick so parent trees never re-render on clock updates. */
function LiveClockStripImpl({ zones }: { zones: string[] }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <ul className="space-y-1.5 font-mono text-sm text-ink tabular-nums">
      {zones.slice(0, 4).map((zone) => (
        <li
          key={zone}
          className="flex justify-between border-b border-line pb-1"
        >
          <span className="text-ink-soft">{labelFor(zone)}</span>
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
  );
}

export const LiveClockStrip = memo(LiveClockStripImpl);
