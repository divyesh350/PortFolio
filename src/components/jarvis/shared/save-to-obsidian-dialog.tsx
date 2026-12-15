/**
 * @file save-to-obsidian-dialog.tsx
 * @description Monochrome modal to save any JARVIS reply or research output into Obsidian,
 *              suggest a note title, link to a WorkspaceProject, and index into AI memory.
 */

"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BookOpen, Check, Loader2, Sparkles, X } from "lucide-react";

interface ProjectOption {
  id: string;
  title: string;
  status?: string;
}

interface SaveToObsidianDialogProps {
  open: boolean;
  content: string;
  promptHint?: string;
  onClose: () => void;
  onSaved?: (res: {
    relativePath: string;
    projectTitle?: string | null;
    memoryIndexed?: boolean;
  }) => void;
}

const FOLDERS = ["02-Research", "01-Ideas", "03-Projects", "00-Inbox"] as const;

export function SaveToObsidianDialog({
  open,
  content,
  promptHint,
  onClose,
  onSaved,
}: SaveToObsidianDialogProps) {
  const [title, setTitle] = useState("");
  const [folder, setFolder] = useState<string>("02-Research");
  const [projectRef, setProjectRef] = useState("");
  const [useAsMemory, setUseAsMemory] = useState(true);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [saving, setSaving] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedPath, setSavedPath] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;

    const loadDefaults = async () => {
      setError(null);
      setSavedPath(null);
      setSuggesting(true);
      try {
        const [titleRes, projRes] = await Promise.all([
          fetch("/api/obsidian/suggest-title", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content, prompt: promptHint }),
          }),
          fetch("/api/life-os/projects", { cache: "no-store" }),
        ]);
        if (!active) return;
        if (titleRes.ok) {
          const data = (await titleRes.json()) as {
            title?: string;
            folder?: string;
          };
          if (data.title) setTitle(data.title);
          if (data.folder) setFolder(data.folder);
        } else {
          const firstLine =
            content
              .split("\n")
              .find((l) => l.trim().length > 3)
              ?.replace(/^[#*\-\s]+/, "")
              .slice(0, 60) ?? "JARVIS Note";
          setTitle(firstLine);
        }
        if (projRes.ok) {
          const raw = (await projRes.json()) as
            ProjectOption[] | { items?: ProjectOption[] };
          const list = Array.isArray(raw) ? raw : (raw.items ?? []);
          setProjects(list);
        }
      } catch {
        if (active) setTitle("JARVIS Research Note");
      } finally {
        if (active) setSuggesting(false);
      }
    };

    void loadDefaults();

    return () => {
      active = false;
    };
  }, [open, content, promptHint]);

  if (!open) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle || saving) return;
    setSaving(true);
    setError(null);

    try {
      const res = await fetch("/api/obsidian/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: cleanTitle,
          content,
          folder,
          tags: ["jarvis", useAsMemory ? "memory" : "note"],
          projectRef: projectRef || null,
          useAsMemory,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as {
          detail?: string;
          error?: string;
        };
        throw new Error(
          err.detail || err.error || `Save failed (${res.status})`,
        );
      }
      const data = (await res.json()) as {
        relativePath: string;
        projectLink?: { projectTitle?: string } | null;
        memoryIndexed?: boolean;
      };
      setSavedPath(data.relativePath);
      onSaved?.({
        relativePath: data.relativePath,
        projectTitle: data.projectLink?.projectTitle ?? null,
        memoryIndexed: data.memoryIndexed,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save note.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Save to Obsidian"
    >
      <div className="w-full max-w-md rounded-2xl border border-cd-line-strong bg-cd-surface p-5 text-cd-text shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BookOpen className="size-4 text-cd-text" aria-hidden="true" />
            <h2 className="font-mono text-xs tracking-label uppercase">
              Save to Obsidian &amp; AI Memory
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1 text-cd-muted hover:text-cd-text"
          >
            <X className="size-4" />
          </button>
        </div>

        {savedPath ? (
          <div className="space-y-4">
            <div className="flex items-start gap-2.5 rounded-xl border border-cd-ok/40 bg-cd-ok/10 p-3 text-xs">
              <Check className="mt-0.5 size-4 shrink-0 text-cd-ok" />
              <div className="space-y-1">
                <p className="font-medium text-cd-text">
                  Saved to Obsidian
                  {useAsMemory ? " & indexed as AI memory" : ""}
                </p>
                <p className="font-mono text-3xs text-cd-muted">{savedPath}</p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Link
                href={`/obsidian?note=${encodeURIComponent(savedPath)}`}
                className="rounded-xl border border-cd-line bg-cd-bg px-3 py-2 font-mono text-3xs tracking-wider text-cd-text uppercase no-underline hover:border-cd-text"
              >
                Open in Obsidian
              </Link>
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl bg-cd-btn-bg px-4 py-2 font-mono text-3xs font-semibold tracking-wider text-cd-btn-ink uppercase"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSave(e)} className="space-y-3.5">
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                  Suggested Note Title
                </label>
                {suggesting ? (
                  <span className="inline-flex items-center gap-1 font-mono text-3xs text-cd-muted">
                    <Sparkles className="size-2.5 animate-pulse" />
                    Suggesting…
                  </span>
                ) : null}
              </div>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                placeholder="Enter note title..."
                className="w-full rounded-xl border border-cd-line bg-cd-bg px-3 py-2 text-xs text-cd-text focus:border-cd-text focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-mono text-3xs tracking-label text-cd-muted uppercase">
                  Vault Folder
                </label>
                <select
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                  className="w-full rounded-xl border border-cd-line bg-cd-bg px-2.5 py-2 text-xs text-cd-text focus:border-cd-text focus:outline-none"
                >
                  {FOLDERS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block font-mono text-3xs tracking-label text-cd-muted uppercase">
                  Link to Project
                </label>
                <select
                  value={projectRef}
                  onChange={(e) => setProjectRef(e.target.value)}
                  className="w-full rounded-xl border border-cd-line bg-cd-bg px-2.5 py-2 text-xs text-cd-text focus:border-cd-text focus:outline-none"
                >
                  <option value="">None (standalone)</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-cd-line bg-cd-bg/60 px-3 py-2.5 text-xs">
              <input
                type="checkbox"
                checked={useAsMemory}
                onChange={(e) => setUseAsMemory(e.target.checked)}
                className="size-3.5 accent-cd-text"
              />
              <div>
                <div className="font-medium text-cd-text">Use as AI Memory</div>
                <div className="text-3xs text-cd-muted">
                  Embed into JARVIS Knowledge Brain for future recall
                </div>
              </div>
            </label>

            {error ? (
              <p className="font-mono text-3xs text-cd-bad">{error}</p>
            ) : null}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-cd-line px-3 py-2 font-mono text-3xs tracking-wider text-cd-muted uppercase hover:text-cd-text"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving || !title.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-cd-btn-bg px-4 py-2 font-mono text-3xs font-semibold tracking-wider text-cd-btn-ink uppercase disabled:opacity-50"
              >
                {saving ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <BookOpen className="size-3.5" />
                )}
                <span>{saving ? "Saving..." : "Save Note"}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
