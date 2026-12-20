import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { cn } from "@/lib/cn";
import { formatIstDate } from "@/lib/ist-format";
import { Folder } from "lucide-react";
import type { ObsidianWorkspace } from "./use-obsidian-workspace";
export default function NotesPanel({
  isLoading,
  filteredNotes,
  notes,
  selectedNote,
  openNote,
}: ObsidianWorkspace) {
  return (
    <>
      {" "}
      <div className="overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md lg:col-span-5">
        {isLoading ? (
          <div className="p-8 text-center font-mono text-xs text-cd-muted">
            Loading vault index…
          </div>
        ) : filteredNotes.length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={<Folder className="size-4" aria-hidden="true" />}
              title={notes.length === 0 ? "No notes indexed yet" : "No matches"}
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
    </>
  );
}
