/**
 * @file context-drawer-panel.tsx
 * @description Optional contextual right drawer (slide-over sheet on mobile) for
 *              Memory Review, Background Agents, Approvals, and Sources.
 */

"use client";
import { ApprovalEditor } from "@/components/jarvis/approvals/approval-editor";
import { ProposalPreview } from "@/components/jarvis/proposal-preview";
import { decideProposalRequest } from "@/lib/proposal-decide";

import { useState } from "react";
import Link from "next/link";
import { Check, Pencil, RefreshCw, Trash2, X } from "lucide-react";
import { AgentActivityCard } from "@/components/jarvis/shared/agent-activity-card";
import { cn } from "@/lib/cn";
import { useChatUiStore, type ContextDrawerTab } from "./chat-ui-store";
import type { ChatWorkspace } from "./use-chat-workspace";

const TABS: { id: ContextDrawerTab; label: string }[] = [
  { id: "memory", label: "Memory" },
  { id: "agents", label: "Agents" },
  { id: "approvals", label: "Approvals" },
  { id: "sources", label: "Sources" },
];

export default function ContextDrawerPanel(workspace: ChatWorkspace) {
  const {
    facts,
    factsLoading,
    refreshFacts,
    approveFact,
    updateFactContent,
    forgetFact,
    retryFactEmbedding,
    backgroundTasks,
    cancelBackgroundTask,
    messages,
    sendPrompt,
    activeSessionId,
    loadMessages,
  } = workspace;
  const open = useChatUiStore((s) => s.contextDrawerOpen);
  const tab = useChatUiStore((s) => s.contextDrawerTab);
  const setTab = useChatUiStore((s) => s.setContextDrawerTab);
  const setOpen = useChatUiStore((s) => s.setContextDrawerOpen);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  if (!open) return null;

  const pendingProposals = messages.flatMap((m) =>
    (m.metadata?.proposals ?? []).filter((p) => p.status === "pending"),
  );
  const sources = messages.flatMap((m) => {
    const out: { key: string; label: string; href: string; kind: string }[] =
      [];
    if (m.metadata?.researchArtifactId) {
      out.push({
        key: `art-${m.metadata.researchArtifactId}`,
        label: "Saved research artifact",
        href: `/artifacts?id=${encodeURIComponent(m.metadata.researchArtifactId)}`,
        kind: "Research",
      });
    }
    for (const note of m.metadata?.notesSaved ?? []) {
      out.push({
        key: `note-${note.relativePath}`,
        label: note.relativePath,
        href: "/obsidian",
        kind: "Note",
      });
    }
    return out;
  });

  const decideProposal = async (
    proposalId: string,
    action: "approve" | "reject",
  ) => {
    setBusyId(proposalId);
    try {
      await decideProposalRequest(proposalId, action);
      await loadMessages(activeSessionId);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <aside
      aria-label="Context drawer"
      className={cn(
        "flex w-80 shrink-0 flex-col overflow-hidden rounded-2xl border border-cd-line bg-cd-surface/95 backdrop-blur-md",
        "max-lg:fixed max-lg:inset-y-16 max-lg:right-3 max-lg:z-40 max-lg:w-[min(22rem,calc(100%-1.5rem))] max-lg:shadow-2xl",
      )}
    >
      <div className="flex items-center justify-between border-b border-cd-line px-3 py-2.5">
        <div
          role="tablist"
          aria-label="Context sections"
          className="flex flex-wrap gap-1"
        >
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={cn(
                "min-h-8 rounded-md px-2 py-1 font-mono text-3xs uppercase transition-colors",
                tab === t.id
                  ? "bg-cd-btn-bg font-semibold text-cd-btn-ink"
                  : "text-cd-muted hover:text-cd-text",
              )}
            >
              {t.label}
              {t.id === "approvals" && pendingProposals.length > 0
                ? ` (${pendingProposals.length})`
                : ""}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Close context drawer"
          className="grid size-8 shrink-0 place-items-center rounded-md text-cd-muted hover:text-cd-text"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex-1 space-y-2.5 overflow-y-auto p-3 text-xs">
        {tab === "memory" ? (
          <>
            <div className="flex items-center justify-between">
              <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                Private facts ({facts.length})
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void refreshFacts()}
                  aria-label="Refresh saved facts"
                  className="rounded-sm border border-cd-line p-1 text-cd-muted hover:text-cd-text"
                >
                  <RefreshCw
                    className={cn("size-3", factsLoading && "animate-spin")}
                  />
                </button>
                <Link
                  href="/brain"
                  className="font-mono text-3xs text-cd-muted underline hover:text-cd-text"
                >
                  Brain
                </Link>
              </div>
            </div>
            {facts.length === 0 ? (
              <p className="text-2xs text-cd-muted">
                No private facts saved yet. Facts extracted from messages show
                their real write receipt and source here.
              </p>
            ) : (
              facts.map((fact) => (
                <div
                  key={fact.id}
                  className="space-y-1.5 rounded-xl border border-cd-line bg-cd-surface-2/70 p-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-cd-text">
                        {fact.title}
                      </p>
                      <div className="mt-0.5 flex flex-wrap gap-1 font-mono text-3xs text-cd-muted uppercase">
                        <span>{fact.factType}</span>
                        <span>·</span>
                        <span
                          className={
                            fact.status === "needs_review"
                              ? "text-cd-text"
                              : fact.status === "saved" ||
                                  fact.status === "confirmed"
                                ? "text-cd-ok"
                                : "text-cd-bad"
                          }
                        >
                          {fact.status.replace("_", " ")}
                        </span>
                        {fact.ingestStatus === "embedding_failed" ? (
                          <span className="text-cd-bad">· no embedding</span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                  {editingId === fact.id ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void updateFactContent(fact.id, editingText).then(() =>
                          setEditingId(null),
                        );
                      }}
                      className="space-y-1.5"
                    >
                      <textarea
                        rows={2}
                        value={editingText}
                        onChange={(e) => setEditingText(e.target.value)}
                        className="w-full rounded-md border border-cd-line-strong bg-cd-bg px-2 py-1 text-2xs text-cd-text focus:border-cd-text focus:outline-none"
                      />
                      <div className="flex justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="rounded-sm border border-cd-line px-2 py-0.5 font-mono text-3xs text-cd-muted"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="rounded-sm bg-cd-btn-bg px-2 py-0.5 font-mono text-3xs font-semibold text-cd-btn-ink"
                        >
                          Save
                        </button>
                      </div>
                    </form>
                  ) : (
                    <p className="text-2xs/relaxed wrap-break-word text-cd-text-soft">
                      {fact.content}
                    </p>
                  )}
                  {fact.evidenceQuote ? (
                    <p className="truncate font-mono text-3xs text-cd-faint">
                      Source: &ldquo;{fact.evidenceQuote}&rdquo;
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    {fact.status === "needs_review" ? (
                      <button
                        type="button"
                        onClick={() => void approveFact(fact.id)}
                        className="inline-flex min-h-7 items-center gap-1 rounded-sm bg-cd-btn-bg px-2 py-0.5 font-mono text-3xs font-semibold text-cd-btn-ink"
                      >
                        <Check className="size-2.5" />
                        Approve
                      </button>
                    ) : null}
                    {fact.ingestStatus === "embedding_failed" ? (
                      <button
                        type="button"
                        onClick={() => void retryFactEmbedding(fact.id)}
                        className="inline-flex min-h-7 items-center gap-1 rounded-sm border border-cd-line px-2 py-0.5 font-mono text-3xs text-cd-text hover:border-cd-text"
                      >
                        <RefreshCw className="size-2.5" />
                        Retry embed
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(fact.id);
                        setEditingText(fact.content);
                      }}
                      className="inline-flex min-h-7 items-center gap-1 rounded-sm border border-cd-line px-2 py-0.5 font-mono text-3xs text-cd-muted hover:text-cd-text"
                    >
                      <Pencil className="size-2.5" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => void forgetFact(fact.id)}
                      className="inline-flex min-h-7 items-center gap-1 rounded-sm border border-cd-line px-2 py-0.5 font-mono text-3xs text-cd-muted hover:text-cd-bad"
                    >
                      <Trash2 className="size-2.5" />
                      Forget
                    </button>
                  </div>
                </div>
              ))
            )}
          </>
        ) : null}

        {tab === "agents" ? (
          <AgentActivityCard
            tasks={backgroundTasks}
            emptyText="No background tasks in this workspace. Try: 'Research X and Y in the background while we talk.'"
            onCancel={(id) => void cancelBackgroundTask(id)}
            onAskFollowUp={(t) =>
              void sendPrompt(`Summarize the findings from "${t.title}".`)
            }
            compact
          />
        ) : null}

        {tab === "approvals" ? (
          pendingProposals.length === 0 ? (
            <p className="text-2xs text-cd-muted">
              No pending approvals. Writes, emails, and job submissions wait
              here before running.
            </p>
          ) : (
            pendingProposals.map((p) => (
              <div
                key={p.proposalId}
                className="space-y-2 rounded-xl border border-cd-line bg-cd-surface-2/70 p-2.5"
              >
                <p className="text-xs font-medium text-cd-text">{p.summary}</p>
                <ProposalPreview payload={p.payload} />
                <ApprovalEditor
                  proposalId={p.proposalId}
                  payload={p.payload}
                  onResolved={() => void loadMessages(activeSessionId)}
                />
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    disabled={busyId === p.proposalId}
                    onClick={() => void decideProposal(p.proposalId, "approve")}
                    className="min-h-8 rounded-md bg-cd-btn-bg px-3 py-1 font-mono text-3xs font-semibold text-cd-btn-ink uppercase disabled:opacity-50"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    disabled={busyId === p.proposalId}
                    onClick={() => void decideProposal(p.proposalId, "reject")}
                    className="min-h-8 rounded-md border border-cd-line px-3 py-1 font-mono text-3xs text-cd-muted uppercase hover:text-cd-bad disabled:opacity-50"
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))
          )
        ) : null}

        {tab === "sources" ? (
          sources.length === 0 ? (
            <p className="text-2xs text-cd-muted">
              Saved notes and research artifacts from this chat will appear
              here.
            </p>
          ) : (
            sources.map((s) => (
              <Link
                key={s.key}
                href={s.href}
                className="block rounded-xl border border-cd-line bg-cd-surface-2/70 px-3 py-2 text-xs text-cd-text no-underline hover:border-cd-text"
              >
                <span className="block font-mono text-3xs text-cd-muted uppercase">
                  {s.kind}
                </span>
                <span className="block truncate">{s.label}</span>
              </Link>
            ))
          )
        ) : null}
      </div>
    </aside>
  );
}
