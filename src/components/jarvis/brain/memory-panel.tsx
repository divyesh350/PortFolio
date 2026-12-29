import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTrigger,
} from "@/components/jarvis/spatial/workspace-dialog";
import { cn } from "@/lib/cn";
import { Eye, EyeOff, Plus, RefreshCw, Sparkles } from "lucide-react";
import type { BrainWorkspace } from "./use-brain-workspace";
export default function MemoryPanel({
  addDialogOpen,
  setAddDialogOpen,
  handleCreateMemory,
  newMem,
  setNewMem,
  busyAction,
  handleSyncVault,
  handleCompact,
}: BrainWorkspace) {
  return (
    <>
      <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
        <div className="mb-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
          Memory operations
        </div>
        <div className="grid grid-cols-1 gap-1.5">
          <Dialog open={addDialogOpen} onOpenChange={setAddDialogOpen}>
            <DialogTrigger asChild>
              <Button variant="primary" size="default" className="w-full">
                <Plus className="size-3.5" aria-hidden="true" />
                <span>Add Memory</span>
              </Button>
            </DialogTrigger>
            <DialogContent title="Save & Embed Memory">
              <form onSubmit={handleCreateMemory} className="space-y-3">
                <div>
                  <label className="mb-1 block font-mono text-3xs tracking-label text-cd-muted uppercase">
                    Title (optional)
                  </label>
                  <input
                    type="text"
                    value={newMem.title}
                    onChange={(e) =>
                      setNewMem((p) => ({ ...p, title: e.target.value }))
                    }
                    placeholder="Short memory headline…"
                    className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-mono text-3xs tracking-label text-cd-muted uppercase">
                    Fact, rule, or experience
                  </label>
                  <textarea
                    rows={4}
                    value={newMem.content}
                    onChange={(e) =>
                      setNewMem((p) => ({ ...p, content: e.target.value }))
                    }
                    placeholder="Write a clear memory statement that JARVIS can retrieve and link…"
                    className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
                    required
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block font-mono text-3xs tracking-label text-cd-muted uppercase">
                      Category
                    </label>
                    <input
                      type="text"
                      value={newMem.category}
                      onChange={(e) =>
                        setNewMem((p) => ({ ...p, category: e.target.value }))
                      }
                      placeholder="personal"
                      className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-mono text-3xs tracking-label text-cd-muted uppercase">
                      Entity key
                    </label>
                    <input
                      type="text"
                      value={newMem.entityKey}
                      onChange={(e) =>
                        setNewMem((p) => ({
                          ...p,
                          entityKey: e.target.value,
                        }))
                      }
                      placeholder="project:jarvis"
                      className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between border-t border-cd-line pt-3">
                  <button
                    type="button"
                    onClick={() =>
                      setNewMem((p) => ({ ...p, isPublic: !p.isPublic }))
                    }
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 font-mono text-3xs uppercase transition-colors",
                      newMem.isPublic
                        ? "border-cd-ok/40 bg-cd-ok/15 text-cd-ok"
                        : "border-cd-line text-cd-muted hover:text-cd-text",
                    )}
                  >
                    {newMem.isPublic ? (
                      <Eye className="size-3" />
                    ) : (
                      <EyeOff className="size-3" />
                    )}
                    <span>
                      {newMem.isPublic ? "Public-safe" : "Private memory"}
                    </span>
                  </button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="default"
                    disabled={busyAction === "create"}
                  >
                    {busyAction === "create" ? "Embedding…" : "Save & Embed"}
                  </Button>
                </div>
              </form>
            </DialogContent>
          </Dialog>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleSyncVault()}
              className="inline-flex items-center justify-center gap-1 rounded-lg border border-cd-line px-2 py-1.5 font-mono text-3xs text-cd-text uppercase transition-colors hover:border-cd-text disabled:opacity-50"
            >
              <RefreshCw
                className={cn(
                  "size-3",
                  busyAction === "sync" && "animate-spin",
                )}
                aria-hidden="true"
              />
              <span>Sync Vault</span>
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleCompact()}
              className="inline-flex items-center justify-center gap-1 rounded-lg border border-cd-line px-2 py-1.5 font-mono text-3xs text-cd-text uppercase transition-colors hover:border-cd-text disabled:opacity-50"
            >
              <Sparkles className="size-3" aria-hidden="true" />
              <span>Compact</span>
            </button>
          </div>
        </div>
      </section>
    </>
  );
}
