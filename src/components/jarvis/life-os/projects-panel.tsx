import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Plus, Trash2 } from "lucide-react";
import { PRIORITY_OPTIONS, PROJECT_STATUS_OPTIONS } from "./life-os-model";
import type { LifeOsWorkspace } from "./use-life-os-workspace";
export default function ProjectsPanel({
  createProject,
  newProjectTitle,
  setNewProjectTitle,
  newProjectSummary,
  setNewProjectSummary,
  newProjectStatus,
  setNewProjectStatus,
  newProjectPriority,
  setNewProjectPriority,
  newProjectArea,
  setNewProjectArea,
  areas,
  newProjectGoal,
  setNewProjectGoal,
  goals,
  projects,
  updateProject,
  deleteProject,
}: LifeOsWorkspace) {
  return (
    <>
      <div className="space-y-4">
        <form
          onSubmit={createProject}
          className="flex flex-wrap gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md"
        >
          <input
            type="text"
            id="projectTitle"
            name="projectTitle"
            value={newProjectTitle}
            onChange={(e) => setNewProjectTitle(e.target.value)}
            placeholder="New workspace project…"
            className="min-w-[200px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <input
            type="text"
            id="projectSummary"
            name="projectSummary"
            value={newProjectSummary}
            onChange={(e) => setNewProjectSummary(e.target.value)}
            placeholder="Summary (optional)"
            className="min-w-[150px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <select
            id="projectStatus"
            name="projectStatus"
            value={newProjectStatus}
            onChange={(e) => setNewProjectStatus(e.target.value)}
            className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            {PROJECT_STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select
            id="projectPriority"
            name="projectPriority"
            value={newProjectPriority}
            onChange={(e) => setNewProjectPriority(e.target.value)}
            className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            {PRIORITY_OPTIONS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <select
            id="projectArea"
            name="projectArea"
            value={newProjectArea}
            onChange={(e) => setNewProjectArea(e.target.value)}
            className="w-32 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            <option value="">None</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <select
            id="projectGoal"
            name="projectGoal"
            value={newProjectGoal}
            onChange={(e) => setNewProjectGoal(e.target.value)}
            className="w-32 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            <option value="">None</option>
            {goals.map((g) => (
              <option key={g.id} value={g.id}>
                {g.title}
              </option>
            ))}
          </select>
          <Button type="submit" variant="primary" size="default">
            <Plus className="size-3.5" />
            <span>Add Project</span>
          </Button>
        </form>

        {projects.length === 0 ? (
          <EmptyState
            title="No workspace projects"
            description="Create projects to group related tasks and Brain goals."
          />
        ) : (
          <div className="divide-y divide-cd-line overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
            {projects.map((p) => (
              <div
                key={p.id}
                className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex flex-col gap-1">
                  <span className="text-sm font-medium text-cd-text">
                    {p.title}
                  </span>
                  {p.summary && (
                    <p className="line-clamp-1 text-xs text-cd-muted">
                      {p.summary}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2 font-mono text-3xs text-cd-muted">
                    {p.areaId && (
                      <span>
                        Area: {areas.find((a) => a.id === p.areaId)?.name}
                      </span>
                    )}
                    {p.goalId && (
                      <span>
                        Goal: {goals.find((g) => g.id === p.goalId)?.title}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge>{p.priority}</Badge>
                  <Badge dot tone={p.status === "active" ? "ok" : "default"}>
                    {p.status}
                  </Badge>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      updateProject(
                        p,
                        "status",
                        p.status === "completed" ? "active" : "completed",
                      )
                    }
                  >
                    {p.status === "completed" ? "Reopen" : "Complete"}
                  </Button>
                  <ConfirmDialog
                    title="Delete project"
                    description={`Delete "${p.title}" permanently?`}
                    onConfirm={() => deleteProject(p.id)}
                    trigger={
                      <Button variant="ghost" size="sm">
                        <Trash2 className="size-3.5 text-cd-muted hover:text-cd-bad" />
                      </Button>
                    }
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
