import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
} from "@/components/jarvis/spatial/workspace-dialog";
import type { SkillsWorkspace } from "./use-skills-workspace";
export default function EditSkillPanel({
  showForm,
  setShowForm,
  editingSkill,
  handleSubmit,
  formData,
  setFormData,
}: SkillsWorkspace) {
  return (
    <>
      {" "}
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent title={editingSkill ? "Edit Skill" : "Add Skill"}>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                  Slug *
                </label>
                <input
                  type="text"
                  required
                  value={formData.slug}
                  onChange={(e) =>
                    setFormData({ ...formData, slug: e.target.value })
                  }
                  disabled={!!editingSkill}
                  placeholder="daily-brief"
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text disabled:opacity-60"
                />
              </div>
              <div>
                <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                  Name *
                </label>
                <input
                  type="text"
                  required
                  value={formData.name}
                  onChange={(e) =>
                    setFormData({ ...formData, name: e.target.value })
                  }
                  placeholder="Daily Brief"
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-xs text-cd-text outline-none focus:border-cd-text"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Description *
              </label>
              <textarea
                required
                rows={3}
                value={formData.description}
                onChange={(e) =>
                  setFormData({ ...formData, description: e.target.value })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-xs text-cd-text outline-none focus:border-cd-text"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                  Category
                </label>
                <select
                  value={formData.category}
                  onChange={(e) =>
                    setFormData({ ...formData, category: e.target.value })
                  }
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                >
                  <option value="ops">Operations</option>
                  <option value="dev">Development</option>
                  <option value="research">Research</option>
                  <option value="writing">Writing</option>
                  <option value="analysis">Analysis</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                  Obsidian Skill Path
                </label>
                <input
                  type="text"
                  value={formData.vaultPath}
                  onChange={(e) =>
                    setFormData({ ...formData, vaultPath: e.target.value })
                  }
                  placeholder="90-Skills/daily-brief.md"
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
                />
              </div>
            </div>
            <label className="flex items-center gap-2 font-mono text-xs text-cd-muted">
              <input
                type="checkbox"
                checked={formData.isPinnedToDeck}
                onChange={(e) =>
                  setFormData({ ...formData, isPinnedToDeck: e.target.checked })
                }
                className="accent-white"
              />
              <span>Pin to Today Neural Core deck</span>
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
                {editingSkill ? "Save Changes" : "Create Skill"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
