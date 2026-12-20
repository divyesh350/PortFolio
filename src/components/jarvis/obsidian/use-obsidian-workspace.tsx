import { type JarvisBannerNotice } from "@/components/jarvis/jarvis-hud-nav";
import { type StatStripItem } from "@/components/ui/stat-strip";
import { useCallback, useEffect, useMemo, useState } from "react";
import { LifeProject, Note, NoteDetail } from "./obsidian-model";

export function useObsidianWorkspace() {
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

  return {
    setShowNewDialog,
    handleCompileWiki,
    compiling,
    handleSync,
    syncing,
    notice,
    setNotice,
    stats,
    searchQuery,
    setSearchQuery,
    selectedFolder,
    setSelectedFolder,
    folders,
    isLoading,
    filteredNotes,
    notes,
    selectedNote,
    openNote,
    loadingDetail,
    projects,
    linkProjectId,
    setLinkProjectId,
    handleLinkProject,
    setEditingBody,
    editingBody,
    backlinks,
    handleSaveEdit,
    editContent,
    setEditContent,
    showNewDialog,
    handleCreateNote,
    newTitle,
    setNewTitle,
    newFolder,
    setNewFolder,
    newProjectRef,
    setNewProjectRef,
    newBody,
    setNewBody,
  };
}
export type ObsidianWorkspace = ReturnType<typeof useObsidianWorkspace>;
