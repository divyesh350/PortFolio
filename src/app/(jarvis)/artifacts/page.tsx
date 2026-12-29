"use client";
import DrivePanel from "@/components/jarvis/artifacts/drive-panel";
import { PageHeader } from "@/components/jarvis/spatial/workspace-page-header";
import {
  JarvisPageShell,
  JarvisStatusBanner,
} from "@/components/jarvis/jarvis-hud-nav";
import { Button } from "@/components/ui/button";
import { StatStrip } from "@/components/ui/stat-strip";
import { Archive, Plus } from "lucide-react";

import ArtifactEditorPanel from "@/components/jarvis/artifacts/artifact-editor-panel";
import LibraryPanel from "@/components/jarvis/artifacts/library-panel";
import PreviewPanel from "@/components/jarvis/artifacts/preview-panel";
import { useArtifactsWorkspace } from "@/components/jarvis/artifacts/use-artifacts-workspace";
export default function ArtifactsPage() {
  const workspace = useArtifactsWorkspace();
  const {
    showArchived,
    setShowArchived,
    setEditingArtifact,
    resetForm,
    setShowForm,
    notice,
    setNotice,
    stats,
  } = workspace;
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

      <DrivePanel />
      <StatStrip items={stats} className="mb-6" />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <LibraryPanel {...workspace} />

        <PreviewPanel {...workspace} />
      </div>

      <ArtifactEditorPanel {...workspace} />
    </JarvisPageShell>
  );
}
