import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Archive, Plus, RotateCcw, Trash2 } from "lucide-react";
import { COLOR_OPTIONS, ICON_OPTIONS } from "./life-os-model";
import type { LifeOsWorkspace } from "./use-life-os-workspace";
export default function AreasPanel({
  createArea,
  newAreaSlug,
  setNewAreaSlug,
  newAreaName,
  setNewAreaName,
  newAreaIcon,
  setNewAreaIcon,
  newAreaColor,
  setNewAreaColor,
  areas,
  updateArea,
  deleteArea,
}: LifeOsWorkspace) {
  return (
    <>
      <div className="space-y-4">
        <form
          onSubmit={createArea}
          className="flex flex-wrap gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md"
        >
          <input
            type="text"
            id="areaSlug"
            name="areaSlug"
            value={newAreaSlug}
            onChange={(e) => setNewAreaSlug(e.target.value)}
            placeholder="Slug (e.g. health)"
            className="w-32 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <input
            type="text"
            id="areaName"
            name="areaName"
            value={newAreaName}
            onChange={(e) => setNewAreaName(e.target.value)}
            placeholder="Name"
            className="min-w-[150px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <select
            id="areaIcon"
            name="areaIcon"
            value={newAreaIcon}
            onChange={(e) => setNewAreaIcon(e.target.value)}
            className="w-32 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            {ICON_OPTIONS.map((icon) => (
              <option key={icon} value={icon}>
                {icon}
              </option>
            ))}
          </select>
          <select
            id="areaColor"
            name="areaColor"
            value={newAreaColor}
            onChange={(e) => setNewAreaColor(e.target.value)}
            className="w-32 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            {COLOR_OPTIONS.map((color) => (
              <option key={color} value={color}>
                {color}
              </option>
            ))}
          </select>
          <Button type="submit" variant="primary" size="default">
            <Plus className="size-3.5" />
            <span>Add Area</span>
          </Button>
        </form>

        {areas.length === 0 ? (
          <EmptyState
            title="No areas defined"
            description="Create life areas to organize goals, projects, and habits."
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {areas.map((area) => (
              <div
                key={area.id}
                className="flex flex-col gap-3 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="font-mono text-3xs text-cd-muted uppercase">
                      {area.slug}
                    </span>
                    <h3 className="mt-0.5 text-sm font-semibold text-cd-text">
                      {area.name}
                    </h3>
                    {area.description && (
                      <p className="mt-1 line-clamp-2 text-xs text-cd-muted">
                        {area.description}
                      </p>
                    )}
                  </div>
                  <Badge dot tone={area.isArchived ? "default" : "ok"}>
                    {area.isArchived ? "Archived" : "Active"}
                  </Badge>
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      updateArea(area, "isArchived", !area.isArchived)
                    }
                  >
                    {area.isArchived ? (
                      <RotateCcw className="size-3.5" />
                    ) : (
                      <Archive className="size-3.5" />
                    )}
                  </Button>
                  <ConfirmDialog
                    title="Delete area"
                    description={`Delete "${area.name}" permanently?`}
                    onConfirm={() => deleteArea(area.id)}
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
