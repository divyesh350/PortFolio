import { JarvisMarkdown } from "@/components/jarvis/shared/jarvis-markdown";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Archive,
  Download,
  FileCode2,
  Pencil,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { downloadArtifact } from "./artifacts-model";
import type { ArtifactsWorkspace } from "./use-artifacts-workspace";
export default function PreviewPanel({
  selected,
  handleToggleArchive,
  handleEdit,
  handleDelete,
}: ArtifactsWorkspace) {
  return (
    <>
      {" "}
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
    </>
  );
}
