/**
 * @file facts-privacy-panel.tsx
 * @description Structured private facts, review queue, embedding retries,
 *              and tombstone-guarded Forget controls for `/brain`.
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Pencil, RefreshCw, Shield, Trash2 } from "lucide-react";
import type { MemoryFactDto } from "@/components/jarvis/chat/chat-model";
import { cn } from "@/lib/cn";

export function FactsPrivacyPanel({
  onNotice,
  onChanged,
}: {
  onNotice: (notice: { tone: "ok" | "bad"; text: string }) => void;
  onChanged?: () => void;
}) {
  const [facts, setFacts] = useState<MemoryFactDto[]>([]);
  const [counts, setCounts] = useState({
    total: 0,
    needsReview: 0,
    failedEmbedding: 0,
  });
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"active" | "needs_review" | "history">(
    "active",
  );
  const [topicToForget, setTopicToForget] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: "100" });
      if (filter === "needs_review") qs.set("status", "needs_review");
      if (filter === "history") qs.set("include_history", "true");
      const res = await fetch(`/api/brain/facts?${qs.toString()}`, {
        cache: "no-store",
      });
      if (res.ok) {
        const data = (await res.json()) as {
          facts: MemoryFactDto[];
          counts: {
            total: number;
            needsReview: number;
            failedEmbedding: number;
          };
        };
        setFacts(data.facts ?? []);
        if (data.counts) setCounts(data.counts);
      }
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    let cancelled = false;
    const qs = new URLSearchParams({ limit: "100" });
    if (filter === "needs_review") qs.set("status", "needs_review");
    if (filter === "history") qs.set("include_history", "true");
    void fetch(`/api/brain/facts?${qs.toString()}`, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          facts: MemoryFactDto[];
          counts: {
            total: number;
            needsReview: number;
            failedEmbedding: number;
          };
        };
        if (cancelled) return;
        setFacts(data.facts ?? []);
        if (data.counts) setCounts(data.counts);
      })
      .catch(() => {
        if (!cancelled) {
          onNotice({ tone: "bad", text: "Could not load saved facts." });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [filter, onNotice]);

  const act = async (
    id: string,
    fn: () => Promise<Response>,
    okMsg: string,
  ) => {
    setBusy(id);
    try {
      const res = await fn();
      if (res.ok) {
        onNotice({ tone: "ok", text: okMsg });
        await load();
        onChanged?.();
      } else {
        onNotice({ tone: "bad", text: "Memory action failed. Try again." });
      }
    } finally {
      setBusy(null);
    }
  };

  const forgetTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = topicToForget.trim();
    if (!clean) return;
    setBusy("forget-topic");
    try {
      const res = await fetch("/api/brain/forget", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topicQuery: clean }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          forgottenCount: number;
          retentionNote?: string;
        };
        setTopicToForget("");
        onNotice({
          tone: "ok",
          text: `Forgot ${data.forgottenCount} matching record(s). ${data.retentionNote ?? ""}`.trim(),
        });
        await load();
        onChanged?.();
      } else {
        onNotice({ tone: "bad", text: "Could not forget topic." });
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto flex size-full max-w-4xl flex-col gap-4 overflow-y-auto px-4 pt-6 pb-24">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cd-line pb-3">
        <div>
          <h2 className="text-lg font-semibold text-cd-text">
            Facts, Sources &amp; Privacy
          </h2>
          <p className="font-mono text-2xs text-cd-muted">
            {counts.total} fact(s) · {counts.needsReview} need review ·{" "}
            {counts.failedEmbedding} missing embeddings
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {(["active", "needs_review", "history"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={cn(
                "min-h-9 rounded-lg border px-3 font-mono text-3xs uppercase transition-colors",
                filter === tab
                  ? "border-cd-text bg-cd-btn-bg font-semibold text-cd-btn-ink"
                  : "border-cd-line bg-cd-surface text-cd-muted hover:text-cd-text",
              )}
            >
              {tab.replace("_", " ")}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void load()}
            aria-label="Refresh facts"
            className="grid size-9 place-items-center rounded-lg border border-cd-line bg-cd-surface text-cd-muted hover:border-cd-text hover:text-cd-text"
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
          </button>
        </div>
      </div>

      {/* Privacy & Forget Topic Control */}
      <form
        onSubmit={forgetTopic}
        className="rounded-xl border border-cd-line bg-cd-surface/85 p-3.5"
      >
        <div className="mb-2 flex items-center gap-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
          <Shield className="size-3.5" aria-hidden="true" />
          <span>Forget by topic</span>
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={topicToForget}
            onChange={(e) => setTopicToForget(e.target.value)}
            placeholder="e.g. income, old address, project name…"
            className="min-w-0 flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-text focus:outline-none"
          />
          <button
            type="submit"
            disabled={!topicToForget.trim() || busy === "forget-topic"}
            className="min-h-9 rounded-lg border border-cd-bad/50 bg-cd-bad/10 px-4 font-mono text-3xs font-semibold text-cd-bad uppercase hover:border-cd-bad disabled:opacity-50"
          >
            Forget &amp; Tombstone
          </button>
        </div>
        <p className="mt-2 text-2xs text-cd-faint">
          Removes active facts, embeddings, summaries, and caches, and writes a
          tombstone so pending workers cannot recreate them. Existing encrypted
          database backups expire on their normal retention schedule.
        </p>
      </form>

      {/* Fact Cards */}
      <div className="space-y-2.5">
        {facts.length === 0 ? (
          <p className="rounded-xl border border-cd-line bg-cd-surface/60 p-6 text-center text-xs text-cd-muted">
            {loading ? "Loading saved facts…" : "No facts match this view."}
          </p>
        ) : (
          facts.map((fact) => (
            <div
              key={fact.id}
              className="space-y-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3.5"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-medium text-cd-text">
                    {fact.title}
                  </h3>
                  <div className="mt-0.5 flex flex-wrap gap-1.5 font-mono text-3xs text-cd-muted uppercase">
                    <span>{fact.factType}</span>
                    <span>·</span>
                    <span>{fact.category}</span>
                    <span>·</span>
                    <span
                      className={
                        fact.status === "saved" || fact.status === "confirmed"
                          ? "text-cd-ok"
                          : fact.status === "forgotten" ||
                              fact.status === "failed"
                            ? "text-cd-bad"
                            : "text-cd-text"
                      }
                    >
                      {fact.status.replace("_", " ")}
                    </span>
                    {fact.ingestStatus === "embedding_failed" ? (
                      <span className="text-cd-bad">· embedding failed</span>
                    ) : null}
                    <span>·</span>
                    <span>{fact.isPublic ? "public" : "private"}</span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {fact.status === "needs_review" ? (
                    <button
                      type="button"
                      disabled={busy === fact.id}
                      onClick={() =>
                        void act(
                          fact.id,
                          () =>
                            fetch(
                              `/api/brain/memories/${encodeURIComponent(fact.id)}`,
                              {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  status: "confirmed",
                                  isActive: true,
                                }),
                              },
                            ),
                          "Fact approved.",
                        )
                      }
                      className="inline-flex min-h-8 items-center gap-1 rounded-md bg-cd-btn-bg px-2.5 font-mono text-3xs font-semibold text-cd-btn-ink uppercase"
                    >
                      <Check className="size-3" />
                      Approve
                    </button>
                  ) : null}
                  {fact.ingestStatus === "embedding_failed" ? (
                    <button
                      type="button"
                      disabled={busy === fact.id}
                      onClick={() =>
                        void act(
                          fact.id,
                          () =>
                            fetch(
                              `/api/brain/memories/${encodeURIComponent(fact.id)}/retry`,
                              { method: "POST" },
                            ),
                          "Embedding retried.",
                        )
                      }
                      className="inline-flex min-h-8 items-center gap-1 rounded-md border border-cd-line px-2.5 font-mono text-3xs text-cd-text uppercase hover:border-cd-text"
                    >
                      <RefreshCw className="size-3" />
                      Retry Embed
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(fact.id);
                      setEditingText(fact.content);
                    }}
                    className="inline-flex min-h-8 items-center gap-1 rounded-md border border-cd-line px-2.5 font-mono text-3xs text-cd-muted uppercase hover:text-cd-text"
                  >
                    <Pencil className="size-3" />
                    Edit
                  </button>
                  <button
                    type="button"
                    disabled={busy === fact.id}
                    onClick={() =>
                      void act(
                        fact.id,
                        () =>
                          fetch("/api/brain/forget", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ memoryId: fact.id }),
                          }),
                        "Fact forgotten.",
                      )
                    }
                    className="inline-flex min-h-8 items-center gap-1 rounded-md border border-cd-line px-2.5 font-mono text-3xs text-cd-muted uppercase hover:text-cd-bad"
                  >
                    <Trash2 className="size-3" />
                    Forget
                  </button>
                </div>
              </div>
              {editingId === fact.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act(
                      fact.id,
                      () =>
                        fetch(
                          `/api/brain/memories/${encodeURIComponent(fact.id)}`,
                          {
                            method: "PATCH",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              content: editingText.trim(),
                              status: "confirmed",
                            }),
                          },
                        ),
                      "Fact updated.",
                    ).then(() => setEditingId(null));
                  }}
                  className="space-y-2"
                >
                  <textarea
                    rows={2}
                    value={editingText}
                    onChange={(e) => setEditingText(e.target.value)}
                    className="w-full rounded-lg border border-cd-line-strong bg-cd-bg px-3 py-2 text-xs text-cd-text focus:border-cd-text focus:outline-none"
                  />
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="rounded-md border border-cd-line px-2.5 py-1 font-mono text-3xs text-cd-muted uppercase"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="rounded-md bg-cd-btn-bg px-3 py-1 font-mono text-3xs font-semibold text-cd-btn-ink uppercase"
                    >
                      Save
                    </button>
                  </div>
                </form>
              ) : (
                <p className="text-sm/relaxed wrap-break-word text-cd-text-soft">
                  {fact.content}
                </p>
              )}
              {fact.evidenceQuote ? (
                <p className="font-mono text-3xs text-cd-faint">
                  Evidence: &ldquo;{fact.evidenceQuote}&rdquo;
                </p>
              ) : null}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
