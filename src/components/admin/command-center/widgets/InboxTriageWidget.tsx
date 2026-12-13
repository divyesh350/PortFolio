"use client";

import { useState } from "react";
import { Mail, RefreshCw } from "lucide-react";
import { WidgetShell } from "./MicroAppsWidget";

interface InboxItem {
  threadId?: string;
  sender?: string;
  subject?: string;
  reason?: string;
}

export function InboxTriageWidget({
  items: initialItems,
  refreshEndpoint = "/api/jarvis/inbox/triage/refresh",
}: {
  items: InboxItem[];
  refreshEndpoint?: string;
}) {
  const [items, setItems] = useState(initialItems);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function refresh() {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(refreshEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!res.ok) throw new Error("Refresh failed");
      const data = (await res.json()) as { items?: InboxItem[] };
      setItems(data.items ?? []);
    } catch {
      setError("Could not refresh inbox.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <WidgetShell
      title="Inbox Triage"
      icon={Mail}
      action={
        <button
          type="button"
          aria-label="Refresh inbox"
          onClick={() => void refresh()}
          disabled={loading}
          className="rounded-sm border border-line p-1 text-ink-soft hover:text-ink"
        >
          <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} />
        </button>
      }
    >
      {items.length === 0 ? (
        <a
          href="/admin/settings"
          className="inline-block rounded-sm border border-line px-2 py-1 font-mono text-xs text-ink-soft hover:text-ink"
        >
          Connect Gmail
        </a>
      ) : (
        <ul className="space-y-2">
          {items.slice(0, 5).map((item, idx) => (
            <li
              key={item.threadId ?? idx}
              className="border-b border-line pb-2 text-sm"
            >
              <p className="truncate font-medium text-ink">{item.sender}</p>
              <p className="truncate text-ink-soft">{item.subject}</p>
              <p className="mt-1 line-clamp-1 text-xs">{item.reason}</p>
              <a
                href={`/admin/chat?prompt=${encodeURIComponent(`Draft a reply to Gmail thread ${item.threadId ?? ""} (${item.subject ?? ""}). Create a draft only; do not send.`)}`}
                className="mt-1 inline-block font-mono text-3xs tracking-wide text-ink-soft uppercase hover:text-ink"
              >
                Draft Reply
              </a>
            </li>
          ))}
        </ul>
      )}
      {error ? <p className="mt-2 text-xs text-ink-soft">{error}</p> : null}
    </WidgetShell>
  );
}
