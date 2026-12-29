import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
} from "@/components/jarvis/spatial/workspace-dialog";
import type { ObsidianWorkspace } from "./use-obsidian-workspace";
export default function CreateNotePanel({
  showNewDialog,
  setShowNewDialog,
  handleCreateNote,
  newTitle,
  setNewTitle,
  newFolder,
  setNewFolder,
  newProjectRef,
  setNewProjectRef,
  projects,
  newBody,
  setNewBody,
}: ObsidianWorkspace) {
  return (
    <>
      {" "}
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
    </>
  );
}
