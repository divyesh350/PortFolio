import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { cn } from "@/lib/cn";
import { formatIstDate } from "@/lib/ist-format";
import { FileCode2, Star } from "lucide-react";
import type { ArtifactsWorkspace } from "./use-artifacts-workspace";
export default function LibraryPanel({
  isLoading,
  artifacts,
  setSelected,
  selected,
}: ArtifactsWorkspace) {
  return (
    <>
      {" "}
      <div className="overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md lg:col-span-5">
        {isLoading ? (
          <div className="p-8 text-center font-mono text-xs text-cd-muted">
            Loading artifacts…
          </div>
        ) : artifacts.length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={<FileCode2 className="size-4" aria-hidden="true" />}
              title="No artifacts yet"
              description="Run a skill or create an artifact to inspect outputs here."
            />
          </div>
        ) : (
          <ul className="max-h-[580px] divide-y divide-cd-line overflow-y-auto">
            {artifacts.map((artifact) => (
              <li key={artifact.id}>
                <button
                  type="button"
                  onClick={() => setSelected(artifact)}
                  className={cn(
                    "w-full px-4 py-3 text-left transition-colors",
                    selected?.id === artifact.id
                      ? "bg-cd-surface-2"
                      : "hover:bg-cd-surface-2/60",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium text-cd-text">
                      {artifact.title}
                    </span>
                    {artifact.isPinnedApp ? (
                      <Star className="size-3 shrink-0 text-cd-text" />
                    ) : null}
                  </div>
                  {artifact.summary ? (
                    <p className="mt-1 truncate text-xs text-cd-muted">
                      {artifact.summary}
                    </p>
                  ) : null}
                  <div className="mt-2 flex items-center gap-2 font-mono text-3xs text-cd-faint uppercase">
                    <Badge>{artifact.kind}</Badge>
                    <span>{artifact.sourceType}</span>
                    <span className="ml-auto">
                      {formatIstDate(artifact.createdAt) ?? ""}
                    </span>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
