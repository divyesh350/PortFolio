import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { cn } from "@/lib/cn";
import { BookOpen, FileText, Save } from "lucide-react";
import type { ObsidianWorkspace } from "./use-obsidian-workspace";
export default function ReaderPanel({
  selectedNote,
  loadingDetail,
  projects,
  linkProjectId,
  setLinkProjectId,
  handleLinkProject,
  setEditingBody,
  editingBody,
  backlinks,
  openNote,
  notes,
  handleSaveEdit,
  editContent,
  setEditContent,
}: ObsidianWorkspace) {
  return (
    <>
      {" "}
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
                  {selectedNote.folder} · {selectedNote.chunkCount ?? 0} chunks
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
    </>
  );
}
