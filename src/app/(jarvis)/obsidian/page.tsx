/**
 * @file page.tsx
 * @description JARVIS Obsidian Vault — Split-pane Second Brain explorer with
 *              live Markdown reader, wikilink navigation, and vault sync.
 */

"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  BookOpen,
  FileText,
  Folder,
  Link2,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
} from "lucide-react";
import {
  JarvisPageShell,
  JarvisStatusBanner,
  type JarvisBannerNotice,
} from "@/components/jarvis/jarvis-hud-nav";
import { PageHeader } from "@/components/admin/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { StatStrip, type StatStripItem } from "@/components/ui/stat-strip";
import { cn } from "@/lib/cn";
import { formatIstDate } from "@/lib/ist-format";

interface Note {
  id: string;
  relativePath: string;
  folder: string;
  title: string;
  tags: string[];
  wikilinks?: string[];
  isPublic?: boolean;
  chunkCount?: number;
  lastIndexedAt: string;
}

interface NoteDetail extends Note {
  content: string | null;
}

interface LifeProject {
  id: string;
  title: string;
}

export default function ObsidianPage() {
  const [notes, setNotes] = useState<Note[]>([]);
  const [projects, setProjects] = useState<LifeProject[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [compiling, setCompiling] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedFolder, setSelectedFolder] = useState("");
  const [selectedNote, setSelectedNote] = useState<NoteDetail | null>(null);
  const [backlinks, setBacklinks] = useState<
    Array<{ relativePath: string; title: string }>
  >([]);
  const [editingBody, setEditingBody] = useState(false);
  const [editContent, setEditContent] = useState("");
  const [linkProjectId, setLinkProjectId] = useState("");
  const [showNewDialog, setShowNewDialog] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newFolder, setNewFolder] = useState("00-Inbox/Thoughts");
  const [newBody, setNewBody] = useState("");
  const [newProjectRef, setNewProjectRef] = useState("");
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [notice, setNotice] = useState<JarvisBannerNotice | null>(null);

  const folders = useMemo(
    () => [...new Set(notes.map((n) => n.folder))].sort(),
    [notes],
  );

  const fetchNotes = useCallback(async () => {
    try {
      const res = await fetch("/api/obsidian/notes?limit=500", {
        cache: "no-store",
      });
      if (res.ok) {
        setNotes((await res.json()) as Note[]);
      }
    } catch {
      setNotice({ tone: "bad", text: "Failed to load Obsidian note index." });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/api/obsidian/notes?limit=500", { cache: "no-store" }),
      fetch("/api/life-os/projects", { cache: "no-store" }),
    ])
      .then(async ([nRes, pRes]) => {
        if (!active) return;
        if (nRes.ok) setNotes((await nRes.json()) as Note[]);
        if (pRes.ok) setProjects((await pRes.json()) as LifeProject[]);
      })
      .catch(() => {
        if (active) {
          setNotice({
            tone: "bad",
            text: "Failed to load Obsidian note index.",
          });
        }
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const openNote = async (relPath: string) => {
    setLoadingDetail(true);
    setEditingBody(false);
    try {
      const encoded = relPath.split("/").map(encodeURIComponent).join("/");
      const [res, blRes] = await Promise.all([
        fetch(`/api/obsidian/notes/${encoded}`, { cache: "no-store" }),
        fetch(`/api/obsidian/backlinks/${encoded}`, { cache: "no-store" }),
      ]);
      if (res.ok) {
        const detail = (await res.json()) as NoteDetail;
        setSelectedNote(detail);
        setEditContent(detail.content ?? "");
      } else {
        setNotice({ tone: "bad", text: `Could not load ${relPath}.` });
      }
      if (blRes.ok) {
        const bl = (await blRes.json()) as {
          incoming?: Array<{ relativePath: string; title: string }>;
        };
        setBacklinks(bl.incoming ?? []);
      }
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!selectedNote) return;
    const encoded = selectedNote.relativePath
      .split("/")
      .map(encodeURIComponent)
      .join("/");
    const res = await fetch(`/api/obsidian/notes/${encoded}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: editContent }),
    });
    if (res.ok) {
      setEditingBody(false);
      setNotice({ tone: "ok", text: `Saved ${selectedNote.relativePath}.` });
      await openNote(selectedNote.relativePath);
      await fetchNotes();
    }
  };

  const handleLinkProject = async () => {
    if (!selectedNote || !linkProjectId) return;
    const res = await fetch("/api/obsidian/link-project", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        noteRelPath: selectedNote.relativePath,
        projectRef: linkProjectId,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        projectTitle?: string;
        projectHubPath?: string;
      };
      setNotice({
        tone: "ok",
        text: `Linked note ↔ Project '${data.projectTitle}' (${data.projectHubPath}).`,
      });
      await openNote(selectedNote.relativePath);
      await fetchNotes();
    }
  };

  const handleCreateNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    const res = await fetch("/api/obsidian/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: newTitle.trim(),
        content: newBody,
        folder: newFolder,
        tags: ["jarvis"],
        projectRef: newProjectRef || null,
      }),
    });
    if (res.ok) {
      const created = (await res.json()) as { relativePath: string };
      setShowNewDialog(false);
      setNewTitle("");
      setNewBody("");
      setNotice({ tone: "ok", text: `Created ${created.relativePath}.` });
      await fetchNotes();
      await openNote(created.relativePath);
    }
  };

  const handleCompileWiki = async () => {
    setCompiling(true);
    try {
      const res = await fetch("/api/obsidian/wiki/compile", { method: "POST" });
      if (res.ok) {
        const data = (await res.json()) as {
          compiled: number;
          skipped: number;
        };
        setNotice({
          tone: "ok",
          text: `Living Wiki compiled: ${data.compiled} updated, ${data.skipped} unchanged.`,
        });
        await fetchNotes();
      }
    } finally {
      setCompiling(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      const res = await fetch("/api/obsidian/sync", { method: "POST" });
      if (res.ok) {
        const d = (await res.json()) as {
          synced: number;
          updated: number;
          removed: number;
          unchanged: number;
        };
        setNotice({
          tone: "ok",
          text: `Vault synced: ${d.synced} new, ${d.updated} updated, ${d.removed} removed, ${d.unchanged} unchanged.`,
        });
        await fetchNotes();
      } else {
        setNotice({ tone: "bad", text: "Vault sync failed." });
      }
    } finally {
      setSyncing(false);
    }
  };

  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return notes.filter((note) => {
      const matchesSearch =
        !q ||
        note.title.toLowerCase().includes(q) ||
        note.relativePath.toLowerCase().includes(q) ||
        note.tags.some((t) => t.toLowerCase().includes(q));
      const matchesFolder = !selectedFolder || note.folder === selectedFolder;
      return matchesSearch && matchesFolder;
    });
  }, [notes, searchQuery, selectedFolder]);

  const totalChunks = notes.reduce((sum, n) => sum + (n.chunkCount ?? 0), 0);
  const publicCount = notes.filter((n) => n.isPublic).length;

  const stats: StatStripItem[] = [
    {
      id: "notes",
      label: "Indexed Notes",
      value: notes.length,
      sublabel: "Obsidian Markdown",
    },
    {
      id: "folders",
      label: "Folders",
      value: folders.length,
      sublabel: "Vault taxonomy",
    },
    {
      id: "chunks",
      label: "RAG Chunks",
      value: totalChunks,
      sublabel: "768d vectors",
    },
    {
      id: "public",
      label: "Public Safe",
      value: publicCount,
      sublabel: "Recruiter AI visible",
      href: "/brain",
    },
  ];

  return (
    <JarvisPageShell>
      <PageHeader
        eyebrow="JARVIS · Second Brain"
        title="Obsidian Vault"
        description="Browse indexed Markdown notes, inspect [[wikilinks]] and Markdown contents, or re-sync with pgvector."
        actions={
          <>
            <Button variant="outline" onClick={() => setShowNewDialog(true)}>
              <Plus className="size-3.5" aria-hidden="true" />
              <span>New Note</span>
            </Button>
            <Button
              variant="outline"
              onClick={() => void handleCompileWiki()}
              disabled={compiling}
            >
              <Sparkles className="size-3.5" aria-hidden="true" />
              <span>{compiling ? "Compiling…" : "Compile Wiki"}</span>
            </Button>
            <Button variant="outline" asChild>
              <Link href="/brain" className="no-underline">
                <Link2 className="size-3.5" aria-hidden="true" />
                <span>Brain Graph</span>
                <ArrowUpRight className="size-3.5" aria-hidden="true" />
              </Link>
            </Button>
            <Button
              variant="primary"
              onClick={() => void handleSync()}
              disabled={syncing}
            >
              <RefreshCw
                className={cn("size-3.5", syncing && "animate-spin")}
                aria-hidden="true"
              />
              <span>{syncing ? "Syncing…" : "Sync Vault"}</span>
            </Button>
          </>
        }
      />

      <JarvisStatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      <StatStrip items={stats} className="mb-6" />

      {/* Search & Folder Filters */}
      <div className="mb-5 flex flex-col gap-3 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md sm:flex-row">
        <div className="relative flex-1">
          <Search
            className="absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-cd-faint"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search notes by title, path, or #tag…"
            className="w-full rounded-lg border border-cd-line bg-cd-bg py-2 pr-3 pl-9 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
        </div>
        <select
          value={selectedFolder}
          onChange={(e) => setSelectedFolder(e.target.value)}
          className="min-w-[210px] rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
        >
          <option value="">All Folders ({folders.length})</option>
          {folders.map((folder) => (
            <option key={folder} value={folder}>
              {folder}
            </option>
          ))}
        </select>
      </div>

      {/* Split Pane: Index + Reader */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md lg:col-span-5">
          {isLoading ? (
            <div className="p-8 text-center font-mono text-xs text-cd-muted">
              Loading vault index…
            </div>
          ) : filteredNotes.length === 0 ? (
            <div className="p-4">
              <EmptyState
                icon={<Folder className="size-4" aria-hidden="true" />}
                title={
                  notes.length === 0 ? "No notes indexed yet" : "No matches"
                }
                description={
                  notes.length === 0
                    ? "Run Sync Vault to scan your Obsidian vault."
                    : "Try clearing the folder filter or search term."
                }
              />
            </div>
          ) : (
            <ul className="max-h-[600px] divide-y divide-cd-line overflow-y-auto">
              {filteredNotes.map((note) => {
                const active = selectedNote?.relativePath === note.relativePath;
                return (
                  <li key={note.id}>
                    <button
                      type="button"
                      onClick={() => void openNote(note.relativePath)}
                      className={cn(
                        "w-full px-4 py-3 text-left transition-colors",
                        active ? "bg-cd-surface-2" : "hover:bg-cd-surface-2/60",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium text-cd-text">
                          {note.title}
                        </span>
                        {note.isPublic ? (
                          <Badge dot tone="ok">
                            public
                          </Badge>
                        ) : null}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-3xs text-cd-muted">
                        {note.relativePath}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1">
                        {note.tags.slice(0, 3).map((tag) => (
                          <span
                            key={tag}
                            className="rounded-sm border border-cd-line bg-cd-bg px-1.5 py-0.5 font-mono text-3xs text-cd-text-soft"
                          >
                            #{tag}
                          </span>
                        ))}
                        <span className="ml-auto font-mono text-3xs text-cd-faint">
                          {formatIstDate(note.lastIndexedAt) ?? ""}
                        </span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md lg:col-span-7">
          {!selectedNote ? (
            <EmptyState
              icon={<BookOpen className="size-4" aria-hidden="true" />}
              title="Select a note to inspect"
              description="Read its Markdown body, follow [[wikilinks]], and check vector chunk indexing."
              className="h-full min-h-[340px]"
            />
          ) : loadingDetail ? (
            <div className="flex min-h-[340px] items-center justify-center font-mono text-xs text-cd-muted">
              Loading Markdown…
            </div>
          ) : (
            <div className="space-y-4">
              <div className="border-b border-cd-line pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-3xs text-cd-muted uppercase">
                    {selectedNote.folder} · {selectedNote.chunkCount ?? 0}{" "}
                    chunks
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {projects.length > 0 ? (
                      <div className="flex items-center gap-1">
                        <select
                          value={linkProjectId}
                          onChange={(e) => setLinkProjectId(e.target.value)}
                          className="rounded-md border border-cd-line bg-cd-bg px-2 py-1 font-mono text-3xs text-cd-text outline-none"
                        >
                          <option value="">Link to Project…</option>
                          {projects.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.title}
                            </option>
                          ))}
                        </select>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!linkProjectId}
                          onClick={() => void handleLinkProject()}
                        >
                          Link
                        </Button>
                      </div>
                    ) : null}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setEditingBody((v) => !v)}
                    >
                      {editingBody ? "Cancel" : "Edit"}
                    </Button>
                  </div>
                </div>
                <h2 className="mt-1 text-lg font-semibold text-cd-text">
                  {selectedNote.title}
                </h2>
                <p className="font-mono text-3xs text-cd-faint">
                  {selectedNote.relativePath}
                </p>
              </div>

              {backlinks.length > 0 ? (
                <div>
                  <div className="mb-1.5 font-mono text-3xs text-cd-muted uppercase">
                    Incoming Backlinks ({backlinks.length})
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {backlinks.map((b) => (
                      <button
                        key={b.relativePath}
                        type="button"
                        onClick={() => void openNote(b.relativePath)}
                        className="rounded-md border border-cd-line bg-cd-bg px-2 py-0.5 font-mono text-3xs text-cd-text hover:border-cd-text"
                      >
                        ← {b.title}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {(selectedNote.wikilinks?.length ?? 0) > 0 ? (
                <div>
                  <div className="mb-1.5 font-mono text-3xs text-cd-muted uppercase">
                    Outgoing [[Wikilinks]]
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedNote.wikilinks?.map((link) => {
                      const target = notes.find(
                        (n) =>
                          n.relativePath === link ||
                          n.title.toLowerCase() === link.toLowerCase(),
                      );
                      return (
                        <button
                          key={link}
                          type="button"
                          disabled={!target}
                          onClick={() =>
                            target && void openNote(target.relativePath)
                          }
                          className={cn(
                            "rounded-md border px-2 py-0.5 font-mono text-3xs",
                            target
                              ? "border-cd-line-strong bg-cd-surface-2 text-cd-text hover:border-cd-text"
                              : "border-cd-line text-cd-faint opacity-70",
                          )}
                        >
                          [[{link}]]
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-1.5 font-mono text-3xs text-cd-muted uppercase">
                  <span className="inline-flex items-center gap-1.5">
                    <FileText className="size-3" aria-hidden="true" />
                    <span>Markdown Content</span>
                  </span>
                  {editingBody ? (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => void handleSaveEdit()}
                    >
                      <Save className="size-3" aria-hidden="true" />
                      <span>Save &amp; Index</span>
                    </Button>
                  ) : null}
                </div>
                {editingBody ? (
                  <textarea
                    rows={16}
                    value={editContent}
                    onChange={(e) => setEditContent(e.target.value)}
                    className="w-full rounded-lg border border-cd-line bg-cd-bg p-3.5 font-mono text-xs/relaxed text-cd-text outline-none focus:border-cd-text"
                  />
                ) : (
                  <pre className="max-h-[420px] overflow-auto rounded-lg border border-cd-line bg-cd-bg/80 p-3.5 font-mono text-xs/relaxed whitespace-pre-wrap text-cd-text-soft">
                    {selectedNote.content ??
                      "Raw Markdown file is not mounted at OBSIDIAN_VAULT_PATH on this host."}
                  </pre>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <Dialog open={showNewDialog} onOpenChange={setShowNewDialog}>
        <DialogContent title="New Obsidian Note">
          <form onSubmit={handleCreateNote} className="space-y-3">
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Title
              </label>
              <input
                type="text"
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-xs text-cd-text outline-none"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                  Folder
                </label>
                <select
                  value={newFolder}
                  onChange={(e) => setNewFolder(e.target.value)}
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                >
                  <option value="00-Inbox/Thoughts">00-Inbox/Thoughts</option>
                  <option value="01-Ideas">01-Ideas</option>
                  <option value="02-Research">02-Research</option>
                  <option value="03-Study">03-Study</option>
                  <option value="04-Decisions">04-Decisions</option>
                  <option value="06-Projects">06-Projects</option>
                  <option value="10-Raw">10-Raw</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                  Link Project (Optional)
                </label>
                <select
                  value={newProjectRef}
                  onChange={(e) => setNewProjectRef(e.target.value)}
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                >
                  <option value="">None</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Markdown Content
              </label>
              <textarea
                rows={7}
                required
                value={newBody}
                onChange={(e) => setNewBody(e.target.value)}
                className="w-full rounded-lg border border-cd-line bg-cd-bg p-3 font-mono text-xs text-cd-text outline-none"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowNewDialog(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary">
                Create &amp; Index
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </JarvisPageShell>
  );
}
