/**
 * @file ingest-studio.tsx
 * @description Ingest tab — 4-mode unified ingestion (Files, Web URL, GitHub, Manual Note).
 *              Refactored from KnowledgeUploader ingestion half.
 *
 * @responsibilities
 * - Tabbed ingestion modes with category, title, public toggle
 * - File drop zone, URL input, GitHub repo input, textarea
 * - Submit to /api/admin/brain/ingest, show queued/inline status
 * - Success/error feedback toasts
 *
 * @dependencies
 * - react: useState, useRef
 * - lucide-react: Upload, Globe, Github, FileText, CheckCircle, AlertCircle
 * - src/components/ui/button, input, select, textarea, card, badge
 *
 * @usedBy
 * - src/components/admin/brain/brain-workspace.tsx
 *
 * @author Divyesh
 * @created 2026-12-14
 */

"use client";

import { useState, useRef } from "react";
import {
  Upload,
  Globe,
  GitBranch,
  FileText,
  CheckCircle,
  AlertCircle,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";

type IngestTab = "file" | "url" | "github" | "text";

const CATEGORIES = [
  "career",
  "venture",
  "finance",
  "habit",
  "personal",
  "other",
] as const;

const TAB_CONFIG = [
  {
    id: "file",
    label: "Files",
    icon: Upload,
    description: "PDF, DOCX, TXT, MD (max 8 MB)",
  },
  {
    id: "url",
    label: "Web URL",
    icon: Globe,
    description: "Scraped via Firecrawl Remote MCP",
  },
  {
    id: "github",
    label: "GitHub",
    icon: GitBranch,
    description: "owner/repo or full URL",
  },
  {
    id: "text",
    label: "Manual Note",
    icon: FileText,
    description: "Write dense technical specs or notes",
  },
] as const;

export function IngestStudio({
  onRefresh,
}: {
  onRefresh: () => Promise<void>;
}) {
  const [activeTab, setActiveTab] = useState<IngestTab>("file");
  const [category, setCategory] = useState("career");
  const [isPublic, setIsPublic] = useState(false);
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [urlInput, setUrlInput] = useState("");
  const [repoInput, setRepoInput] = useState("");
  const [noteContent, setNoteContent] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (e: React.FormEvent) => {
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
      if (!res.ok) throw new Error(json.error || "Ingestion failed.");

      // Reset form
      setFile(null);
      setUrlInput("");
      setRepoInput("");
      setNoteContent("");
      setTitle("");
      if (fileInputRef.current) fileInputRef.current.value = "";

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
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] ?? null;
    if (f) {
      if (f.size > 8 * 1024 * 1024) {
        setFeedback({ type: "error", text: "File exceeds 8 MB limit." });
        return;
      }
      setFile(f);
    }
  };

  return (
    <Card className="flex h-full flex-col space-y-4 border-line bg-cd-surface/60">
      <div className="space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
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
            {TAB_CONFIG.map((tab, idx) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  type="button"
                  aria-selected={activeTab === tab.id}
                  tabIndex={activeTab === tab.id ? 0 : -1}
                  onClick={() => setActiveTab(tab.id as IngestTab)}
                  onKeyDown={(e) => {
                    const ids = TAB_CONFIG.map((t) => t.id) as IngestTab[];
                    let nextIdx: number | null = null;
                    if (e.key === "ArrowRight")
                      nextIdx = (idx + 1) % ids.length;
                    else if (e.key === "ArrowLeft")
                      nextIdx = (idx - 1 + ids.length) % ids.length;
                    else if (e.key === "Home") nextIdx = 0;
                    else if (e.key === "End") nextIdx = ids.length - 1;
                    if (nextIdx === null) return;
                    e.preventDefault();
                    const nextId = ids[nextIdx]!;
                    setActiveTab(nextId);
                  }}
                  className={cn(
                    "flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 font-mono text-xs transition",
                    activeTab === tab.id
                      ? "bg-cd-btn-bg font-bold text-cd-btn-ink"
                      : "text-mute hover:text-ink",
                  )}
                  title={tab.description}
                >
                  <Icon className="size-3.5" aria-hidden="true" />
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {feedback && (
          <div
            role="status"
            className={cn(
              "rounded-lg border px-3.5 py-2.5 text-xs",
              feedback.type === "ok"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                : "border-red/40 bg-red/10 text-red",
            )}
          >
            <div className="flex items-center gap-2">
              {feedback.type === "ok" ? (
                <CheckCircle className="size-4 shrink-0" />
              ) : (
                <AlertCircle className="size-4 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex-1 space-y-4">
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
              <Input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Architecture Deep-Dive"
                className="w-full rounded-lg border border-line bg-bg"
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
              <input
                type="file"
                ref={fileInputRef}
                accept=".pdf,.docx,.txt,.md,.markdown"
                onChange={handleFileChange}
                className="sr-only"
                id="ingest-file-input"
              />
              <span className="block font-mono text-xs text-ink">
                {file
                  ? `Selected: ${file.name} (${(file.size / 1024).toFixed(1)} KB)`
                  : "Upload PDF, DOCX, TXT, or Markdown file (max 8 MB)"}
              </span>
            </label>
          )}

          {activeTab === "url" && (
            <div>
              <label className="mb-1 block font-mono text-3xs text-mute uppercase">
                Web URL (Scraped via Firecrawl Remote MCP)
              </label>
              <Input
                type="url"
                required
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://docs.example.com/engineering-post"
                className="w-full rounded-lg border border-line bg-bg"
              />
            </div>
          )}

          {activeTab === "github" && (
            <div>
              <label className="mb-1 block font-mono text-3xs text-mute uppercase">
                GitHub Repository (owner/repo or full URL)
              </label>
              <Input
                type="text"
                required
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                placeholder="divyesh/mezudion-core"
                className="w-full rounded-lg border border-line bg-bg font-mono"
              />
            </div>
          )}

          {activeTab === "text" && (
            <div>
              <label className="mb-1 block font-mono text-3xs text-mute uppercase">
                Knowledge Content
              </label>
              <Textarea
                required
                rows={6}
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
                placeholder="Write dense technical specs, architectural tradeoffs, or private operational notes..."
                className="w-full rounded-lg border border-line bg-bg"
              />
            </div>
          )}

          <div className="flex justify-end border-t border-line pt-2">
            <Button
              type="submit"
              disabled={submitting}
              className="font-mono text-xs"
            >
              {submitting ? (
                <>
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  Chunking & Embedding…
                </>
              ) : (
                "Ingest to Brain"
              )}
            </Button>
          </div>
        </form>
      </div>

      {/* Spec reminder */}
      <div className="border-t border-line pt-3 font-mono text-xs text-mute">
        ~800-char chunks · 120 overlap · gemini-embedding-2 · 768d · B2 archived
      </div>
    </Card>
  );
}
