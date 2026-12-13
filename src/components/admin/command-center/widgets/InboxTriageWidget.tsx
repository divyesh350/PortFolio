"use client";

import { WidgetShell } from "./MicroAppsWidget";

interface InboxItem {
  threadId?: string;
  sender?: string;
  subject?: string;
  reason?: string;
}

export function InboxTriageWidget({ items }: { items: InboxItem[] }) {
  return (
    <WidgetShell title="Inbox Triage">
      {items.length === 0 ? (
        <p className="text-sm text-ink-soft">
          No flagged threads. Refresh from Chat.
        </p>
      ) : (
        <ul className="space-y-3">
          {items.slice(0, 5).map((item, idx) => (
            <li
              key={item.threadId ?? idx}
              className="border-b border-line pb-2 text-sm"
            >
              <p className="font-medium text-ink">{item.sender}</p>
              <p className="text-ink-soft">{item.subject}</p>
              <p className="mt-1 text-xs">{item.reason}</p>
            </li>
          ))}
        </ul>
      )}
    </WidgetShell>
  );
}
