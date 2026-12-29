import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
} from "@/components/jarvis/spatial/workspace-dialog";
import type { ArtifactsWorkspace } from "./use-artifacts-workspace";
export default function ArtifactEditorPanel({
  showForm,
  setShowForm,
  editingArtifact,
  handleSubmit,
  formData,
  setFormData,
}: ArtifactsWorkspace) {
  return (
    <>
      {" "}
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
    </>
  );
}
