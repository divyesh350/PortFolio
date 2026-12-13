"use client";

import { CalendarClock } from "lucide-react";
import { LiveClockStrip } from "../LiveClockStrip";
import { WidgetShell } from "./MicroAppsWidget";

export interface AgendaEvent {
  id?: string;
  title?: string;
  start?: string;
}

function countdown(start?: string) {
  if (!start) return "";
  const mins = Math.round((new Date(start).getTime() - Date.now()) / 60000);
  if (mins < 0) return "now";
  if (mins < 60) return `in ${mins}m`;
  return `in ${Math.floor(mins / 60)}h ${mins % 60}m`;
}

export function CalendarClockWidget({
  zones,
  agenda = [],
}: {
  zones: string[];
  agenda?: AgendaEvent[];
}) {
  return (
    <WidgetShell title="Clocks & Agenda" icon={CalendarClock}>
      <LiveClockStrip zones={zones} />
      <div className="mt-3 border-t border-line pt-2">
        {agenda.length === 0 ? (
          <a
            href="/admin/settings"
            className="inline-block rounded-sm border border-line px-2 py-1 font-mono text-xs text-ink-soft hover:text-ink"
          >
            Connect Google Calendar
          </a>
        ) : (
          <ul className="space-y-1.5">
            {agenda.slice(0, 3).map((ev, i) => (
              <li
                key={ev.id ?? i}
                className="flex items-center justify-between gap-2 text-xs"
              >
                <span className="truncate text-ink">{ev.title}</span>
                <span className="shrink-0 rounded-sm border border-line px-1.5 py-0.5 font-mono text-3xs tabular-nums">
                  {countdown(ev.start)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </WidgetShell>
  );
}
