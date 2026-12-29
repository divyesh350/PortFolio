"use client";
import { PageHeader } from "@/components/jarvis/spatial/workspace-page-header";
import {
  JarvisPageShell,
  JarvisStatusBanner,
} from "@/components/jarvis/jarvis-hud-nav";
import { Button } from "@/components/ui/button";
import { StatStrip } from "@/components/ui/stat-strip";
import { cn } from "@/lib/cn";
import { ArrowUpRight, Link2, Plus, RefreshCw, Sparkles } from "lucide-react";
import Link from "next/link";

import CreateNotePanel from "@/components/jarvis/obsidian/create-note-panel";
import FiltersPanel from "@/components/jarvis/obsidian/filters-panel";
import NotesPanel from "@/components/jarvis/obsidian/notes-panel";
import ReaderPanel from "@/components/jarvis/obsidian/reader-panel";
import { useObsidianWorkspace } from "@/components/jarvis/obsidian/use-obsidian-workspace";
export default function ObsidianPage() {
  const workspace = useObsidianWorkspace();
  const {
    setShowNewDialog,
    handleCompileWiki,
    compiling,
    handleSync,
    syncing,
    notice,
    setNotice,
    stats,
  } = workspace;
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
      <FiltersPanel {...workspace} />

      {/* Split Pane: Index + Reader */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <NotesPanel {...workspace} />

        <ReaderPanel {...workspace} />
      </div>

      <CreateNotePanel {...workspace} />
    </JarvisPageShell>
  );
}
