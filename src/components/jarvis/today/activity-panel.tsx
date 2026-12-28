import { useState } from "react";
import { MailPreview } from "./result-dialog";
import CalendarPanel from "./calendar-panel";
import { cn } from "@/lib/cn";
import { Mail, Play, RefreshCw, Sparkles } from "lucide-react";
import Link from "next/link";
import type { TodayWorkspace } from "./use-today-workspace";
export default function ActivityPanel({
  gmailSyncing,
  handleSyncGmail,
  snapshot,
  handleRunSkill,
  handleTriggerAction,
  routinesWithState,
  handleRunRoutine,
}: TodayWorkspace) {
  const [thread, setThread] = useState<string | null>(null);
  const messages = snapshot?.gmailAttention ?? [];
  const groups = new Map<
    string,
    { message: (typeof messages)[number]; count: number }
  >();
  const seen = new Set<string>();
  for (const message of messages) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    const key = message.threadId || message.id;
    const prior = groups.get(key);
    if (prior) prior.count += 1;
    else groups.set(key, { message, count: 1 });
  }
  return (
    <>
      {thread && <MailPreview thread={thread} close={() => setThread(null)} />}
      <CalendarPanel />
      <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
            <Mail className="size-3" aria-hidden="true" />
            <Link href="/mail" className="underline">
              Gmail attention · Open mail
            </Link>
          </span>
          <button
            type="button"
            disabled={gmailSyncing}
            onClick={() => void handleSyncGmail()}
            className="rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-text uppercase hover:border-cd-text disabled:opacity-50"
          >
            {gmailSyncing ? "Syncing…" : "Sync"}
          </button>
        </div>
        {(snapshot?.gmailAttention?.length ?? 0) === 0 ? (
          <p className="font-mono text-2xs text-cd-faint">
            {snapshot?.gmailAttention
              ? "No unread emails flagged for attention."
              : "Gmail status unavailable."}
          </p>
        ) : (
          <ul className="max-h-24 space-y-1 overflow-y-auto text-xs">
            {Array.from(groups.values()).map(({ message: gm, count }) => (
              <li
                key={gm.id}
                className="rounded-md border border-cd-line bg-cd-bg/60 px-2 py-1"
              >
                <div className="truncate font-medium text-cd-text">
                  {gm.threadId ? (
                    <button
                      className="w-full truncate text-left underline"
                      onClick={() => setThread(gm.threadId ?? null)}
                    >
                      {gm.subject}
                    </button>
                  ) : (
                    gm.subject
                  )}
                </div>
                <div className="truncate font-mono text-3xs text-cd-muted">
                  [{gm.urgency}] {gm.sender}
                  {count > 1 ? " · " + count + " messages" : ""}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      {/* Skills Deck · Tap to Run */}
      <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
        <div className="mb-2 flex items-center justify-between">
          <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
            Skills deck · tap to run
          </span>
          <Link
            href="/skills"
            className="font-mono text-3xs text-cd-faint no-underline hover:text-cd-text"
          >
            Manage
          </Link>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(snapshot?.skills ?? []).map((sk) => (
            <button
              key={sk.slug}
              type="button"
              onClick={() => void handleRunSkill(sk.slug)}
              className="inline-flex items-center gap-1 rounded-md border border-cd-line bg-transparent px-2 py-1 font-mono text-3xs text-cd-text transition-colors hover:border-cd-text active:opacity-80"
            >
              <Play className="size-2.5" aria-hidden="true" />
              {sk.name}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void handleTriggerAction("vault_sync")}
            className="inline-flex items-center gap-1 rounded-md border border-cd-line bg-transparent px-2 py-1 font-mono text-3xs text-cd-text transition-colors hover:border-cd-text"
          >
            <RefreshCw className="size-2.5" aria-hidden="true" />
            sync-vault
          </button>
          <button
            type="button"
            onClick={() => void handleTriggerAction("brain_compact")}
            className="inline-flex items-center gap-1 rounded-md border border-cd-line bg-transparent px-2 py-1 font-mono text-3xs text-cd-text transition-colors hover:border-cd-text"
          >
            <Sparkles className="size-2.5" aria-hidden="true" />
            compact-memory
          </button>
        </div>
      </section>
      {/* Routines · IST */}
      <section className="flex min-h-0 flex-1 flex-col rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
        <div className="mb-2 flex items-center justify-between">
          <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
            Routines · IST
          </span>
          <span className="font-mono text-3xs text-cd-faint">
            {routinesWithState.length}
          </span>
        </div>
        <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
          {routinesWithState.map((r) => (
            <li
              key={r.id}
              className={cn(
                "group flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs transition-colors",
                r.state === "next"
                  ? "bg-cd-btn-bg font-medium text-cd-btn-ink"
                  : r.state === "running"
                    ? "border border-cd-ok/40 bg-cd-ok/15 text-cd-ok"
                    : "hover:bg-cd-surface-2/70",
              )}
            >
              <div className="min-w-0">
                <div className="truncate">{r.name}</div>
                <div
                  className={cn(
                    "font-mono text-3xs",
                    r.state === "next" ? "text-cd-btn-ink/75" : "text-cd-faint",
                  )}
                >
                  {r.timeIst} IST
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  title={`Run ${r.name} now`}
                  aria-label={`Run ${r.name} now`}
                  onClick={() => void handleRunRoutine(r.id, r.isSystem)}
                  className={cn(
                    "inline-flex rounded-sm p-1 opacity-75 transition-opacity hover:opacity-100 focus-visible:opacity-100",
                    r.state === "next"
                      ? "hover:bg-black/15"
                      : "hover:bg-cd-line",
                  )}
                >
                  <Play className="size-3" aria-hidden="true" />
                </button>
                <span
                  className={cn(
                    "font-mono text-3xs uppercase",
                    r.state === "next"
                      ? "text-cd-btn-ink"
                      : r.state === "running"
                        ? "font-semibold text-cd-ok"
                        : "text-cd-muted",
                  )}
                >
                  {r.state}
                </span>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
