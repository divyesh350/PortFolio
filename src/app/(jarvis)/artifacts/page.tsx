/**
 * @file page.tsx
 * @description JARVIS Artifacts Workspace — split-pane artifact browser,
 *              Markdown previewer, pinning, and archival controls.
 */

"use client";

import { useState, useEffect, useCallback } from "react";
import {
  Archive,
  Download,
  FileCode2,
  Pencil,
  Plus,
  RotateCcw,
  Star,
  Trash2,
} from "lucide-react";
import {
  JarvisPageShell,
  JarvisStatusBanner,
  type JarvisBannerNotice,
} from "@/components/jarvis/jarvis-hud-nav";
import { JarvisMarkdown } from "@/components/jarvis/shared/jarvis-markdown";
import { PageHeader } from "@/components/admin/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { StatStrip, type StatStripItem } from "@/components/ui/stat-strip";
import { cn } from "@/lib/cn";
import { formatIstDate } from "@/lib/ist-format";

interface Artifact {
  id: string;
  title: string;
  kind: string;
  sourceType: string;
  summary: string | null;
  contentText?: string | null;
  isPinnedApp: boolean;
  isArchived: boolean;
  createdAt: string;
}

function downloadArtifact(artifact: Artifact) {
  const content = artifact.contentText;
  if (!content) return;
  const extension =
    artifact.kind === "json"
      ? "json"
      : artifact.kind === "markdown"
        ? "md"
        : "txt";
  const url = URL.createObjectURL(
    new Blob([content], { type: "text/plain;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `${artifact.title.replace(/[^a-z0-9 -]/gi, "_")}.${extension}`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function ArtifactsPage() {
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [selected, setSelected] = useState<Artifact | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editingArtifact, setEditingArtifact] = useState<Artifact | null>(null);
  const [notice, setNotice] = useState<JarvisBannerNotice | null>(null);
  const [formData, setFormData] = useState({
    title: "",
    kind: "note",
    sourceType: "manual",
    summary: "",
    contentText: "",
    isPinnedApp: false,
  });

  const fetchArtifacts = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/jarvis/artifacts?archived=${showArchived}`,
        { cache: "no-store" },
      );
      if (res.ok) {
        setArtifacts((await res.json()) as Artifact[]);
      }
    } catch {
      setNotice({ tone: "bad", text: "Failed to load artifacts." });
    } finally {
      setIsLoading(false);
    }
  }, [showArchived]);

  useEffect(() => {
    let active = true;
    fetch(`/api/jarvis/artifacts?archived=${showArchived}`, {
      cache: "no-store",
    })
      .then((res) => (res.ok ? (res.json() as Promise<Artifact[]>) : null))
      .then((data) => {
        if (active && data) setArtifacts(data);
      })
      .catch(() => {
        if (active)
          setNotice({ tone: "bad", text: "Failed to load artifacts." });
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [showArchived]);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("id");
    if (!id) return;
    const controller = new AbortController();
    void fetch(`/api/jarvis/artifacts/${encodeURIComponent(id)}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) throw new Error("Artifact unavailable");
        const artifact = (await res.json()) as Artifact;
        if (!controller.signal.aborted) setSelected(artifact);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setNotice({
            tone: "bad",
            text: "Could not open the linked artifact.",
          });
        }
      });
    return () => controller.abort();
  }, []);

  const resetForm = () => {
    setFormData({
      title: "",
      kind: "note",
      sourceType: "manual",
      summary: "",
      contentText: "",
      isPinnedApp: false,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = editingArtifact
      ? `/api/jarvis/artifacts/${editingArtifact.id}`
      : "/api/jarvis/artifacts";
    const method = editingArtifact ? "PATCH" : "POST";

    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(formData),
    });

    if (res.ok) {
      setShowForm(false);
      setEditingArtifact(null);
      resetForm();
      setNotice({
        tone: "ok",
        text: editingArtifact ? "Artifact updated." : "Artifact created.",
      });
      await fetchArtifacts();
    } else {
      setNotice({ tone: "bad", text: "Failed to save artifact." });
    }
  };

  const handleEdit = (artifact: Artifact) => {
    setEditingArtifact(artifact);
    setFormData({
      title: artifact.title,
      kind: artifact.kind,
      sourceType: artifact.sourceType,
      summary: artifact.summary || "",
      contentText: artifact.contentText || "",
      isPinnedApp: artifact.isPinnedApp,
    });
    setShowForm(true);
  };

  const handleDelete = async (id: string) => {
    const res = await fetch(`/api/jarvis/artifacts/${id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      if (selected?.id === id) setSelected(null);
      setNotice({ tone: "ok", text: "Artifact deleted." });
      await fetchArtifacts();
    } else {
      setNotice({ tone: "bad", text: "Failed to delete artifact." });
    }
  };

  const handleToggleArchive = async (artifact: Artifact) => {
    const res = await fetch(`/api/jarvis/artifacts/${artifact.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isArchived: !artifact.isArchived }),
    });
    if (res.ok) {
      setNotice({
        tone: "ok",
        text: artifact.isArchived ? "Artifact restored." : "Artifact archived.",
      });
      await fetchArtifacts();
    }
  };

  const pinnedCount = artifacts.filter((a) => a.isPinnedApp).length;
  const stats: StatStripItem[] = [
    {
      id: "count",
      label: showArchived ? "Archived" : "Active Artifacts",
      value: artifacts.length,
      sublabel: "Skill & chat outputs",
    },
    {
      id: "pinned",
      label: "Pinned",
      value: pinnedCount,
      sublabel: "Quick access",
    },
    {
      id: "skills",
      label: "Skill Outputs",
      value: artifacts.filter((a) => a.sourceType === "skill").length,
      sublabel: "Generated runs",
      href: "/skills",
    },
    {
      id: "brain",
      label: "Memory Links",
      value: "Explore",
      sublabel: "Open Brain graph",
      href: "/brain",
    },
  ];

  return (
    <JarvisPageShell>
      <PageHeader
        eyebrow="JARVIS · Outputs"
        title="Artifacts"
        description="Inspect generated skill reports, Markdown notes, analyses, and documents."
        actions={
          <>
            <Button
              variant={showArchived ? "primary" : "outline"}
              onClick={() => setShowArchived((v) => !v)}
            >
              <Archive className="size-3.5" aria-hidden="true" />
              <span>{showArchived ? "Showing Archived" : "Show Archived"}</span>
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setEditingArtifact(null);
                resetForm();
                setShowForm(true);
              }}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>Add Artifact</span>
            </Button>
          </>
        }
      />

      <JarvisStatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      <StatStrip items={stats} className="mb-6" />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md lg:col-span-5">
          {isLoading ? (
            <div className="p-8 text-center font-mono text-xs text-cd-muted">
              Loading artifacts…
            </div>
          ) : artifacts.length === 0 ? (
            <div className="p-4">
              <EmptyState
                icon={<FileCode2 className="size-4" aria-hidden="true" />}
                title="No artifacts yet"
                description="Run a skill or create an artifact to inspect outputs here."
              />
            </div>
          ) : (
            <ul className="max-h-[580px] divide-y divide-cd-line overflow-y-auto">
              {artifacts.map((artifact) => (
                <li key={artifact.id}>
                  <button
                    type="button"
                    onClick={() => setSelected(artifact)}
                    className={cn(
                      "w-full px-4 py-3 text-left transition-colors",
                      selected?.id === artifact.id
                        ? "bg-cd-surface-2"
                        : "hover:bg-cd-surface-2/60",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium text-cd-text">
                        {artifact.title}
                      </span>
                      {artifact.isPinnedApp ? (
                        <Star className="size-3 shrink-0 text-cd-text" />
                      ) : null}
                    </div>
                    {artifact.summary ? (
                      <p className="mt-1 truncate text-xs text-cd-muted">
                        {artifact.summary}
                      </p>
                    ) : null}
                    <div className="mt-2 flex items-center gap-2 font-mono text-3xs text-cd-faint uppercase">
                      <Badge>{artifact.kind}</Badge>
                      <span>{artifact.sourceType}</span>
                      <span className="ml-auto">
                        {formatIstDate(artifact.createdAt) ?? ""}
                      </span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md lg:col-span-7">
          {!selected ? (
            <EmptyState
              icon={<FileCode2 className="size-4" aria-hidden="true" />}
              title="Select an artifact to preview"
              description="View its generated Markdown content, edit metadata, or archive it."
              className="h-full min-h-[320px]"
            />
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-cd-line pb-3">
                <div>
                  <span className="font-mono text-3xs text-cd-muted uppercase">
                    {selected.kind} · {selected.sourceType}
                  </span>
                  <h2 className="mt-0.5 text-lg font-semibold text-cd-text">
                    {selected.title}
                  </h2>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handleToggleArchive(selected)}
                  >
                    {selected.isArchived ? (
                      <>
                        <RotateCcw className="size-3" />
                        <span>Restore</span>
                      </>
                    ) : (
                      <>
                        <Archive className="size-3" />
                        <span>Archive</span>
                      </>
                    )}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleEdit(selected)}
                  >
                    <Pencil className="size-3" />
                    <span>Edit</span>
                  </Button>
                  {selected.contentText && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => downloadArtifact(selected)}
                    >
                      <Download className="size-3" aria-hidden="true" />
                      <span>Download</span>
                    </Button>
                  )}
                  <ConfirmDialog
                    title="Delete artifact"
                    description={`Delete "${selected.title}" permanently?`}
                    onConfirm={() => void handleDelete(selected.id)}
                    trigger={
                      <Button variant="danger" size="sm">
                        <Trash2 className="size-3" />
                      </Button>
                    }
                  />
                </div>
              </div>

              {selected.summary ? (
                <p className="text-sm text-cd-muted">{selected.summary}</p>
              ) : null}

              {selected.kind === "markdown" && selected.contentText ? (
                <div className="max-h-[420px] overflow-auto rounded-lg border border-cd-line bg-cd-bg/80 p-3.5">
                  <JarvisMarkdown content={selected.contentText} />
                </div>
              ) : (
                <pre className="max-h-[420px] overflow-auto rounded-lg border border-cd-line bg-cd-bg/80 p-3.5 font-mono text-xs/relaxed whitespace-pre-wrap text-cd-text-soft">
                  {selected.contentText || "No body content stored."}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>

      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent
          title={editingArtifact ? "Edit Artifact" : "Add Artifact"}
        >
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Title *
              </label>
              <input
                type="text"
                required
                value={formData.title}
                onChange={(e) =>
                  setFormData({ ...formData, title: e.target.value })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-xs text-cd-text outline-none focus:border-cd-text"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                  Kind
                </label>
                <select
                  value={formData.kind}
                  onChange={(e) =>
                    setFormData({ ...formData, kind: e.target.value })
                  }
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                >
                  <option value="note">Note</option>
                  <option value="code">Code</option>
                  <option value="document">Document</option>
                  <option value="analysis">Analysis</option>
                  <option value="report">Report</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                  Source
                </label>
                <select
                  value={formData.sourceType}
                  onChange={(e) =>
                    setFormData({ ...formData, sourceType: e.target.value })
                  }
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                >
                  <option value="manual">Manual</option>
                  <option value="skill">Skill Output</option>
                  <option value="chat">Chat Message</option>
                  <option value="import">Imported</option>
                </select>
              </div>
            </div>
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Summary
              </label>
              <textarea
                rows={2}
                value={formData.summary}
                onChange={(e) =>
                  setFormData({ ...formData, summary: e.target.value })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-xs text-cd-text outline-none focus:border-cd-text"
              />
            </div>
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Content (Markdown)
              </label>
              <textarea
                rows={6}
                value={formData.contentText}
                onChange={(e) =>
                  setFormData({ ...formData, contentText: e.target.value })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
              />
            </div>
            <label className="flex items-center gap-2 font-mono text-xs text-cd-muted">
              <input
                type="checkbox"
                checked={formData.isPinnedApp}
                onChange={(e) =>
                  setFormData({ ...formData, isPinnedApp: e.target.checked })
                }
                className="accent-white"
              />
              <span>Pin artifact</span>
            </label>
            <div className="flex justify-end gap-2 border-t border-cd-line pt-4">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setShowForm(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary">
                {editingArtifact ? "Save Changes" : "Create Artifact"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </JarvisPageShell>
  );
}
