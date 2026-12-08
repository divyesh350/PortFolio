/**
 * @file knowledge-uploader.tsx
 * @description 4-Tab Unified Knowledge Ingestion Studio & Privacy Firewall Manager for /admin/brain.
 *              Tabs: Files (PDF, DOCX via mammoth, TXT/MD), Web URL (Firecrawl), GitHub Repo,
 *              and Manual Text Note. Includes a searchable Knowledge Table with `isPublic` firewall
 *              toggles (`Public to Recruiter AI` vs `Private Only`) and Learned Persona Rules table.
 *
 * @responsibilities
 * - Render accessible 4-tab ingestion switcher (Files / URL / GitHub / Text) with explicit `isPublic` switch.
 * - Submit multipart or JSON ingestion payloads to POST /api/admin/brain/ingest.
 * - Display searchable KnowledgeEmbedding table with category filter, source badge, and `isPublic` toggle.
 * - Display active & superseded Learned `PersonaRule` rows with 1-click Revoke/Activate controls.
 *
 * @dependencies
 * - react: useMemo, useState
 *
 * @usedBy
 * - src/components/admin/brain/brain-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

"use client";

import React, { useMemo, useState } from "react";

import { useAssistantName } from "@/context/assistant-name-context";

export interface BrainKnowledgeEntry {
  id: string;
  title: string | null;
  content: string;
  category: string;
  sourceType: string;
  sourceRef: string | null;
  b2ObjectKey?: string | null;
  ingestStatus?: string;
  isPublic: boolean;
  isActive: boolean;
  supersededById: string | null;
  createdAt: string;
}

export interface BrainPersonaRuleEntry {
  id: string;
  ruleText: string;
  scope: string;
  sourceMessageId: string | null;
  isActive: boolean;
  supersededById: string | null;
  createdAt: string;
}

interface KnowledgeUploaderProps {
  memories: BrainKnowledgeEntry[];
  rules: BrainPersonaRuleEntry[];
  onRefresh: () => Promise<void>;
  onSelectMemory?: (entry: BrainKnowledgeEntry) => void;
}

type IngestTab = "file" | "url" | "github" | "text";

const CATEGORIES = [
  "career",
  "venture",
  "finance",
  "habit",
  "personal",
  "other",
] as const;

export function KnowledgeUploader({
  memories,
  rules,
  onRefresh,
  onSelectMemory,
}: KnowledgeUploaderProps) {
  const { assistantName } = useAssistantName();
  const [activeTab, setActiveTab] = useState<IngestTab>("file");
  const [category, setCategory] = useState<string>("career");
  const [isPublic, setIsPublic] = useState<boolean>(false);
  const [title, setTitle] = useState<string>("");

  const [file, setFile] = useState<File | null>(null);
  const [urlInput, setUrlInput] = useState<string>("");
  const [repoInput, setRepoInput] = useState<string>("");
  const [noteContent, setNoteContent] = useState<string>("");

  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [visibilityFilter, setVisibilityFilter] = useState<
    "all" | "public" | "private"
  >("all");
  const [showRulesSection, setShowRulesSection] = useState(true);

  const filteredMemories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return memories.filter((m) => {
      if (!m.isActive) return false;
      if (visibilityFilter === "public" && !m.isPublic) return false;
      if (visibilityFilter === "private" && m.isPublic) return false;
      if (!q) return true;
      return (
        m.content.toLowerCase().includes(q) ||
        (m.title ?? "").toLowerCase().includes(q) ||
        (m.sourceRef ?? "").toLowerCase().includes(q) ||
        m.category.toLowerCase().includes(q)
      );
    });
  }, [memories, searchQuery, visibilityFilter]);

  async function handleIngestSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);

    try {
      let res: Response;
      if (activeTab === "file") {
        if (!file) throw new Error("Choose a PDF, DOCX, TXT, or MD file.");
        const form = new FormData();
        form.append("file", file);
        form.append("category", category);
        form.append("isPublic", String(isPublic));
        if (title.trim()) form.append("title", title.trim());
        res = await fetch("/api/admin/brain/ingest", {
          method: "POST",
          body: form,
        });
      } else if (activeTab === "url") {
        res = await fetch("/api/admin/brain/ingest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "url",
            url: urlInput.trim(),
            title: title.trim() || undefined,
            category,
            isPublic,
          }),
        });
      } else if (activeTab === "github") {
        res = await fetch("/api/admin/brain/ingest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "github",
            repo: repoInput.trim(),
            title: title.trim() || undefined,
            category,
            isPublic,
          }),
        });
      } else {
        res = await fetch("/api/admin/brain/ingest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "text",
            title: title.trim() || "Personal Note",
            content: noteContent.trim(),
            category,
            isPublic,
          }),
        });
      }

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Ingestion failed.");
      }

      setFile(null);
      setUrlInput("");
      setRepoInput("");
      setNoteContent("");
      setTitle("");
      await onRefresh();
      setFeedback({
        type: "ok",
        text: json.queued
          ? `Queued "${json.title}" on Inngest for durable background chunking & embedding.`
          : `Ingested "${json.title}" into ${json.chunkCount ?? 0} embedded vector chunk(s) (${isPublic ? "Public to Recruiter AI" : "Private Only"}).`,
      });
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to ingest source.",
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleVisibility(entry: BrainKnowledgeEntry) {
    setBusyId(entry.id);
    setFeedback(null);
    try {
      const res = await fetch("/api/admin/brain/ingest", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target: "memory",
          id: entry.id,
          isPublic: !entry.isPublic,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Update failed.");
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Visibility update failed.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleRule(rule: BrainPersonaRuleEntry) {
    setBusyId(rule.id);
    setFeedback(null);
    try {
      const res = await fetch("/api/admin/brain/ingest", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target: "rule",
          id: rule.id,
          isActive: !rule.isActive,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Rule toggle failed.");
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Rule toggle failed.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteEntry(target: "memory" | "rule", id: string) {
    setBusyId(id);
    setFeedback(null);
    try {
      const res = await fetch("/api/admin/brain/ingest", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target, id }),
      });
      if (!res.ok) throw new Error("Delete failed.");
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Delete failed.",
      });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* 4-Tab Unified Ingestion Card */}
      <section className="space-y-4 rounded-xl border border-line bg-cd-surface/60 p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-lg font-bold tracking-wide text-ink uppercase">
              Unified Knowledge Ingestion Studio
            </h2>
            <p className="text-xs text-mute">
              Auto-chunked (~800 chars), embedded via locked{" "}
              <code className="font-mono text-ink">gemini-embedding-2</code>{" "}
              (768d), and isolated by the Recruiter AI public firewall.
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Knowledge source type"
            className="inline-flex gap-1 rounded-lg border border-line bg-bg p-1"
          >
            {(
              [
                { id: "file", label: "Files" },
                { id: "url", label: "Web URL" },
                { id: "github", label: "GitHub" },
                { id: "text", label: "Manual Note" },
              ] as const
            ).map((tab, idx) => (
              <button
                key={tab.id}
                role="tab"
                id={`knowledge-tab-${tab.id}`}
                type="button"
                aria-selected={activeTab === tab.id}
                tabIndex={activeTab === tab.id ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => {
                  const ids = ["file", "url", "github", "text"] as const;
                  let nextIdx: number | null = null;
                  if (e.key === "ArrowRight") nextIdx = (idx + 1) % ids.length;
                  else if (e.key === "ArrowLeft")
                    nextIdx = (idx - 1 + ids.length) % ids.length;
                  else if (e.key === "Home") nextIdx = 0;
                  else if (e.key === "End") nextIdx = ids.length - 1;
                  if (nextIdx === null) return;
                  e.preventDefault();
                  const nextId = ids[nextIdx]!;
                  setActiveTab(nextId);
                  document.getElementById(`knowledge-tab-${nextId}`)?.focus();
                }}
                className={`cursor-pointer rounded-md px-3 py-1.5 font-mono text-xs transition ${
                  activeTab === tab.id
                    ? "bg-cd-btn-bg font-bold text-cd-btn-ink"
                    : "text-mute hover:text-ink"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {feedback && (
          <div
            role="status"
            className={`rounded-lg border px-3.5 py-2.5 text-xs ${
              feedback.type === "ok"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                : "border-red/40 bg-red/10 text-red"
            }`}
          >
            {feedback.text}
          </div>
        )}

        <form onSubmit={handleIngestSubmit} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div>
              <label className="mb-1 block font-mono text-3xs text-mute uppercase">
                Category
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-xs text-ink outline-hidden focus:border-ink"
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block font-mono text-3xs text-mute uppercase">
                Title (Optional for URL/File/Repo)
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Architecture Deep-Dive"
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-xs text-ink outline-hidden focus:border-ink"
              />
            </div>

            <div className="flex items-end">
              <label className="flex w-full cursor-pointer items-center justify-between rounded-lg border border-line bg-bg px-3 py-2 text-xs">
                <span className="font-medium text-ink">
                  Expose to Public Recruiter AI
                </span>
                <input
                  type="checkbox"
                  checked={isPublic}
                  onChange={(e) => setIsPublic(e.target.checked)}
                  className="size-4 accent-ink"
                />
              </label>
            </div>
          </div>

          {activeTab === "file" && (
            <label className="block cursor-pointer rounded-lg border border-dashed border-line bg-bg/70 p-4 text-center transition hover:border-ink/40">
              <span className="block font-mono text-xs text-ink">
                {file
                  ? `Selected: ${file.name} (${(file.size / 1024).toFixed(1)} KB)`
                  : "Upload PDF, DOCX, TXT, or Markdown file (max 8 MB)"}
              </span>
              <input
                type="file"
                accept=".pdf,.docx,.txt,.md,.markdown"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="sr-only"
              />
            </label>
          )}

          {activeTab === "url" && (
            <div>
              <label className="mb-1 block font-mono text-3xs text-mute uppercase">
                Web URL (Scraped via Firecrawl Remote MCP)
              </label>
              <input
                type="url"
                required
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://docs.example.com/engineering-post"
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-xs text-ink outline-hidden focus:border-ink"
              />
            </div>
          )}

          {activeTab === "github" && (
            <div>
              <label className="mb-1 block font-mono text-3xs text-mute uppercase">
                GitHub Repository (owner/repo or full URL)
              </label>
              <input
                type="text"
                required
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                placeholder="divyesh/mezudion-core"
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-xs text-ink outline-hidden focus:border-ink"
              />
            </div>
          )}

          {activeTab === "text" && (
            <div>
              <label className="mb-1 block font-mono text-3xs text-mute uppercase">
                Knowledge Content
              </label>
              <textarea
                required
                rows={4}
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
                placeholder="Write dense technical specs, architectural tradeoffs, or private operational notes..."
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-xs text-ink outline-hidden focus:border-ink"
              />
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-cd-btn-bg px-4 py-2 font-mono text-xs font-bold text-bg uppercase transition hover:opacity-90 disabled:opacity-50"
            >
              {submitting ? "Chunking & Embedding..." : "Ingest to Brain"}
            </button>
          </div>
        </form>
      </section>

      {/* Learned Persona Rules Panel */}
      <section className="space-y-3 rounded-xl border border-line bg-cd-surface/60 p-5">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-display text-base font-bold tracking-wide text-ink uppercase">
              Learned Operating Rules ({rules.filter((r) => r.isActive).length}{" "}
              Active)
            </h3>
            <p className="text-xs text-mute">
              Auto-captured from your chats via Layer 1 rule detector and
              hot-cached in{" "}
              <code className="font-mono">jarvis:hot:rules:v1</code>.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowRulesSection((v) => !v)}
            className="rounded-sm border border-line px-2.5 py-1 font-mono text-2xs text-mute hover:text-ink"
          >
            {showRulesSection ? "Collapse" : "Expand"}
          </button>
        </div>

        {showRulesSection && (
          <div className="space-y-2">
            {rules.length === 0 ? (
              <p className="py-2 text-xs text-mute">
                No learned behavioral rules recorded yet. Tell {assistantName}{" "}
                e.g. &ldquo;Always keep Telegram summaries under 4
                bullets&rdquo;.
              </p>
            ) : (
              rules.map((r) => (
                <div
                  key={r.id}
                  className="flex flex-col gap-2 rounded-lg border border-line bg-bg/70 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-sm border border-line-strong bg-cd-surface-2 px-2 py-0.5 font-mono text-3xs text-ink uppercase">
                        {r.scope}
                      </span>
                      <span
                        className={`rounded-sm border px-2 py-0.5 font-mono text-3xs uppercase ${
                          r.isActive
                            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                            : "border-line bg-bg text-mute"
                        }`}
                      >
                        {r.isActive ? "Active" : "Superseded / Paused"}
                      </span>
                    </div>
                    <p className="text-xs text-ink">{r.ruleText}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={busyId === r.id}
                      onClick={() => void handleToggleRule(r)}
                      className="rounded-sm border border-line px-2.5 py-1 font-mono text-2xs text-ink hover:border-ink/40"
                    >
                      {r.isActive ? "Revoke" : "Re-Enable"}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === r.id}
                      onClick={() => void handleDeleteEntry("rule", r.id)}
                      className="rounded-sm border border-red/30 px-2 py-1 font-mono text-2xs text-red hover:bg-red/10"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </section>

      {/* Searchable Knowledge Table with Public Firewall Toggle */}
      <section className="space-y-3 rounded-xl border border-line bg-cd-surface/60 p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="font-display text-base font-bold tracking-wide text-ink uppercase">
            Knowledge Firewall & Chunk Registry ({filteredMemories.length})
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search chunks, titles, refs..."
              className="rounded-lg border border-line bg-bg px-3 py-1.5 text-xs text-ink outline-hidden focus:border-ink"
            />
            <select
              value={visibilityFilter}
              onChange={(e) =>
                setVisibilityFilter(
                  e.target.value as "all" | "public" | "private",
                )
              }
              className="rounded-lg border border-line bg-bg px-2.5 py-1.5 font-mono text-xs text-ink outline-hidden focus:border-ink"
            >
              <option value="all">All Visibility</option>
              <option value="public">Public (Recruiter AI)</option>
              <option value="private">Private Only</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="border-b border-line bg-bg/90 font-mono text-3xs tracking-wider text-mute uppercase">
              <tr>
                <th scope="col" className="px-3 py-2">
                  Source & Title
                </th>
                <th scope="col" className="px-3 py-2">
                  Category
                </th>
                <th scope="col" className="px-3 py-2">
                  Excerpt
                </th>
                <th scope="col" className="px-3 py-2">
                  Firewall
                </th>
                <th scope="col" className="px-3 py-2">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {filteredMemories.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-6 text-center text-mute">
                    No matching active knowledge chunks.
                  </td>
                </tr>
              ) : (
                filteredMemories.slice(0, 60).map((m) => (
                  <tr key={m.id} className="hover:bg-bg/40">
                    <td className="px-3 py-2 align-top">
                      <span className="mr-1.5 inline-block rounded-sm border border-line bg-bg px-1.5 py-0.5 font-mono text-3xs text-ink uppercase">
                        {m.sourceType}
                      </span>
                      <span className="font-medium text-ink">
                        {m.title || "Memory Chunk"}
                      </span>
                      {m.ingestStatus && m.ingestStatus !== "ready" && (
                        <span
                          className={`ml-1.5 inline-block rounded-sm border px-1.5 py-0.5 font-mono text-4xs uppercase ${
                            m.ingestStatus === "error"
                              ? "border-red/40 bg-red/10 text-red"
                              : "border-cyan-500/40 bg-cyan-500/10 text-cyan-300"
                          }`}
                        >
                          {m.ingestStatus}
                        </span>
                      )}
                      {m.sourceRef && (
                        <p className="mt-0.5 max-w-xs truncate font-mono text-3xs text-mute">
                          {m.sourceRef}
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-2 align-top font-mono text-2xs text-mute uppercase">
                      {m.category}
                    </td>
                    <td className="max-w-md px-3 py-2 align-top text-ink-soft">
                      <p className="line-clamp-2">{m.content}</p>
                    </td>
                    <td className="px-3 py-2 align-top">
                      <button
                        type="button"
                        disabled={busyId === m.id}
                        onClick={() => void handleToggleVisibility(m)}
                        className={`rounded-full border px-2.5 py-0.5 font-mono text-3xs uppercase transition ${
                          m.isPublic
                            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                            : "border-line-strong bg-cd-surface-2 text-ink hover:bg-white/10"
                        }`}
                      >
                        {m.isPublic ? "Public AI" : "Private Only"}
                      </button>
                    </td>
                    <td className="px-3 py-2 align-top">
                      <div className="flex items-center gap-2">
                        {onSelectMemory && (
                          <button
                            type="button"
                            onClick={() => onSelectMemory(m)}
                            className="rounded-sm border border-line px-2 py-0.5 font-mono text-3xs text-ink hover:border-ink/40"
                          >
                            Inspect
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyId === m.id}
                          onClick={() => void handleDeleteEntry("memory", m.id)}
                          className="rounded-sm border border-red/30 px-2 py-0.5 font-mono text-3xs text-red hover:bg-red/10"
                        >
                          Del
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
