import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogClose,
  DialogContent,
} from "@/components/jarvis/spatial/workspace-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { formatIstDateTime } from "@/lib/ist-format";
import { Pencil, Play, Plus, Square, Star, Trash2, Zap } from "lucide-react";
import type { SkillsWorkspace } from "./use-skills-workspace";
export default function CatalogPanel({
  isLoading,
  catalogError,
  skills,
  setEditingSkill,
  resetForm,
  setShowForm,
  runningSlug,
  handleStopRun,
  handleRun,
  handleEdit,
  handleDelete,
  versionHistory,
  loadVersions,
  handleRollback,
  runResult,
  setRunResult,
}: SkillsWorkspace) {
  return (
    <>
      {" "}
      <div className="overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
        {isLoading ? (
          <div className="p-8 text-center font-mono text-xs text-cd-muted">
            Loading skills…
          </div>
        ) : catalogError ? (
          <div className="p-8 text-center font-mono text-xs text-cd-muted">
            {catalogError} Retry after the API recovers.
          </div>
        ) : skills.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<Zap className="size-4" aria-hidden="true" />}
              title="No skills configured yet"
              description="Add a skill to pin it to Today's Neural Core deck and run it on demand."
              action={
                <Button
                  variant="primary"
                  onClick={() => {
                    setEditingSkill(null);
                    resetForm();
                    setShowForm(true);
                  }}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>Create first skill</span>
                </Button>
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="border-b border-cd-line bg-cd-bg/60 font-mono text-3xs tracking-label text-cd-muted uppercase">
                <tr>
                  <th className="px-5 py-3">Skill</th>
                  <th className="px-5 py-3">Category</th>
                  <th className="px-5 py-3">Stage</th>
                  <th className="px-5 py-3">Last Run</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-cd-line text-sm">
                {skills.map((skill) => (
                  <tr
                    key={skill.id}
                    className="transition-colors hover:bg-cd-surface-2/60"
                  >
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-cd-text">
                          {skill.name}
                        </span>
                        {skill.isPinnedToDeck ? (
                          <Star
                            className="size-3 text-cd-text"
                            aria-label="Pinned to Today deck"
                          />
                        ) : null}
                      </div>
                      <div className="font-mono text-3xs text-cd-muted">
                        /{skill.slug} · {skill.description}
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      <Badge>{skill.category}</Badge>
                    </td>
                    <td className="px-5 py-3.5">
                      <Badge
                        dot
                        tone={
                          skill.lifecycleStage === "proven"
                            ? "ok"
                            : skill.lifecycleStage === "automated"
                              ? "signal"
                              : "default"
                        }
                      >
                        {skill.lifecycleStage}
                        {skill.currentVersionId
                          ? ` · ${skill.currentVersionId.slice(0, 8)}`
                          : ""}
                      </Badge>
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-cd-muted">
                      {skill.lastRunAt
                        ? formatIstDateTime(skill.lastRunAt) || "Recent"
                        : "Never"}
                      {skill.lastRunStatus ? ` (${skill.lastRunStatus})` : ""}
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {runningSlug === skill.slug ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={handleStopRun}
                          >
                            <Square
                              className="size-3 fill-current"
                              aria-hidden="true"
                            />
                            <span>Stop</span>
                          </Button>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void handleRun(skill.slug)}
                          >
                            <Play className="size-3" aria-hidden="true" />
                            <span>Run</span>
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void loadVersions(skill.slug)}
                        >
                          History
                        </Button>
                        {skill.currentVersionId ? (
                          <ConfirmDialog
                            title="Roll back skill"
                            description={`Restore the parent version of "${skill.name}"?`}
                            onConfirm={() => void handleRollback(skill.slug)}
                            trigger={
                              <Button variant="ghost" size="sm">
                                Rollback
                              </Button>
                            }
                          />
                        ) : null}
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleEdit(skill)}
                          aria-label={`Edit ${skill.name}`}
                        >
                          <Pencil className="size-3.5" aria-hidden="true" />
                        </Button>
                        <ConfirmDialog
                          title="Delete skill"
                          description={`Delete skill "${skill.name}"?`}
                          onConfirm={() => void handleDelete(skill.slug)}
                          trigger={
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`Delete ${skill.name}`}
                            >
                              <Trash2 className="size-3.5 text-cd-muted hover:text-cd-bad" />
                            </Button>
                          }
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {Object.entries(versionHistory).map(([slug, rows]) => (
        <section
          key={slug}
          className="mt-4 rounded-xl border border-cd-line bg-cd-surface/85 p-4"
        >
          <h3 className="font-mono text-3xs tracking-label text-cd-muted uppercase">
            Versions · {slug}
          </h3>
          {rows.length === 0 ? (
            <p className="mt-2 text-xs text-cd-muted">
              No versions recorded yet.
            </p>
          ) : (
            <ul className="mt-2 space-y-1 text-xs text-cd-text">
              {rows.map((row) => (
                <li key={row.id}>
                  v{row.version} · {row.status}
                  {row.current ? " · current" : ""}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
      <Dialog
        open={Boolean(runResult)}
        onOpenChange={(open) => {
          if (!open) setRunResult(null);
        }}
      >
        {runResult ? (
          <DialogContent title={`${runResult.slug} · ${runResult.status}`}>
            <div aria-modal="true">
              <p className="mt-2 max-h-64 overflow-y-auto text-xs whitespace-pre-wrap text-cd-muted">
                {runResult.summary}
              </p>
              <div className="mt-4 flex justify-end gap-2">
                {runningSlug ? (
                  <Button variant="outline" size="sm" onClick={handleStopRun}>
                    Cancel
                  </Button>
                ) : null}
                <DialogClose asChild>
                  <Button variant="primary" size="sm">
                    Close
                  </Button>
                </DialogClose>
              </div>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}
