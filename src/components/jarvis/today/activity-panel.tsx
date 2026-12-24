import { useState } from "react";
import { ResultDialog, MailPreview } from "./result-dialog";
import CalendarPanel from "./calendar-panel";
import { cn } from "@/lib/cn";
import { Mail, Play, RefreshCw, Sparkles } from "lucide-react";
import Link from "next/link";
import { JarvisMarkdown } from "@/components/jarvis/shared/jarvis-markdown";
import type { TodayWorkspace } from "./use-today-workspace";
export default function ActivityPanel({
  gmailSyncing,
  handleSyncGmail,
  snapshot,
  handleRunSkill,
  skillResult,
  closeSkill,
  voice,
  handleTriggerAction,
  routinesWithState,
  handleRunRoutine,
}: TodayWorkspace) {
  const [thread, setThread] = useState<string | null>(null);
  return (
    <>
      {thread && <MailPreview thread={thread} close={() => setThread(null)} />}
      {skillResult && (
        <ResultDialog title={skillResult.title} close={closeSkill}>
          <div role="status" className="wrap-anywhere">
            <JarvisMarkdown
              content={skillResult.text.replace(/<br\s*\/?>/gi, "\n")}
            />
          </div>
          {!skillResult.running && (
            <div className="flex flex-wrap gap-3">
              <button
                disabled={voice.voiceState !== "idle"}
                onClick={() => void voice.speakText(skillResult.text)}
              >
                Play excerpt
              </button>
              <button onClick={voice.stopPlayback}>Stop audio</button>
              <Link href="/artifacts">Open artifacts</Link>
            </div>
          )}
        </ResultDialog>
      )}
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
            No unread emails flagged for attention.
          </p>
        ) : (
          <ul className="max-h-24 space-y-1 overflow-y-auto text-xs">
            {snapshot?.gmailAttention?.map((gm) => (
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
              className="rounded-md border border-cd-line bg-transparent px-2 py-1 font-mono text-3xs text-cd-text transition-colors hover:border-cd-text"
            >
              ▶ {sk.name}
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
                  onClick={() => void handleRunRoutine(r.id, r.isSystem)}
                  className={cn(
                    "hidden rounded-sm p-1 group-hover:inline-flex",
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
