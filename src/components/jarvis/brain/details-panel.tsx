import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/cn";
import {
  ArrowRight,
  Crosshair,
  Eye,
  EyeOff,
  FileText,
  Link2,
  Loader2,
  Trash2,
  X,
} from "lucide-react";
import Link from "next/link";
import type { BrainWorkspace } from "./use-brain-workspace";
export default function DetailsPanel({
  selectedNodeId,
  topAnchors,
  loadNodeDetail,
  canvasRef,
  detailLoading,
  nodeDetail,
  setSelectedNodeId,
  setNodeDetail,
  handleTogglePublic,
  handleDeleteMemory,
  groupedLinks,
}: BrainWorkspace) {
  return (
    <>
      <section className="flex min-h-0 flex-[1.5] flex-col rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
        {!selectedNodeId ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                Knowledge anchors · top hubs
              </span>
              <span className="font-mono text-3xs text-cd-faint">
                click to trace
              </span>
            </div>
            {topAnchors.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center px-3 text-center">
                <Link2
                  className="mb-2 size-5 text-cd-faint"
                  aria-hidden="true"
                />
                <h2 className="text-sm font-medium text-cd-text">
                  Select any node on the graph
                </h2>
                <p className="mt-1 text-xs text-cd-muted">
                  Inspect upstream sources and traverse every link.
                </p>
              </div>
            ) : (
              <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
                {topAnchors.map((anchor) => (
                  <button
                    key={anchor.id}
                    type="button"
                    onClick={() => {
                      void loadNodeDetail(anchor.id);
                      canvasRef.current?.focusNode(anchor.id);
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-cd-line/70 bg-cd-bg/50 px-2.5 py-2 text-left transition-colors hover:border-cd-text hover:bg-cd-surface-2"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-3xs text-cd-muted uppercase">
                        {anchor.nodeType} · {anchor.category}
                      </div>
                      <div className="truncate text-xs font-medium text-cd-text">
                        {anchor.label}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-3xs text-cd-faint">
                      {anchor.degree ?? 0} links
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : detailLoading || !nodeDetail ? (
          <div className="flex flex-1 items-center justify-center gap-2 font-mono text-xs text-cd-muted">
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            <span>Loading node provenance…</span>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-0.5">
            {/* Node Header */}
            <div className="border-b border-cd-line pb-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                    {nodeDetail.node.nodeType} · {nodeDetail.node.subType}
                  </span>
                  <h2 className="mt-0.5 text-sm font-semibold text-cd-text">
                    {nodeDetail.node.label}
                  </h2>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      canvasRef.current?.focusNode(nodeDetail.node.id)
                    }
                    className="rounded-sm p-1 text-cd-muted hover:text-cd-text"
                    title="Focus camera on node"
                    aria-label="Focus camera on node"
                  >
                    <Crosshair className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedNodeId(null);
                      setNodeDetail(null);
                    }}
                    className="rounded-sm p-1 text-cd-muted hover:text-cd-text"
                    aria-label="Clear node selection"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-muted uppercase">
                  {nodeDetail.node.category}
                </span>
                {nodeDetail.node.entityKey ? (
                  <span className="rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-text-soft">
                    entity:{nodeDetail.node.entityKey}
                  </span>
                ) : null}
                {nodeDetail.node.nodeType === "memory" ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleTogglePublic(nodeDetail.node)}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 font-mono text-3xs uppercase transition-colors",
                        nodeDetail.node.isPublic
                          ? "border-cd-ok/40 bg-cd-ok/15 text-cd-ok"
                          : "border-cd-line text-cd-muted hover:text-cd-text",
                      )}
                    >
                      {nodeDetail.node.isPublic ? (
                        <Eye className="size-2.5" />
                      ) : (
                        <EyeOff className="size-2.5" />
                      )}
                      {nodeDetail.node.isPublic ? "public" : "private"}
                    </button>
                    <ConfirmDialog
                      title="Archive memory"
                      description={`Archive "${nodeDetail.node.label}" and unlink it from active recall?`}
                      onConfirm={() => void handleDeleteMemory(nodeDetail.node)}
                      trigger={
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-bad uppercase hover:border-cd-bad/50"
                        >
                          <Trash2 className="size-2.5" />
                          archive
                        </button>
                      }
                    />
                  </>
                ) : null}
              </div>

              {nodeDetail.node.content || nodeDetail.node.sublabel ? (
                <div className="mt-2.5">
                  <div className="mb-1 font-mono text-3xs tracking-label text-cd-muted uppercase">
                    Memory &amp; Information
                  </div>
                  <p className="max-h-36 overflow-y-auto rounded-lg border border-cd-line/70 bg-cd-bg/60 p-2.5 text-xs/relaxed whitespace-pre-wrap text-cd-text-soft">
                    {nodeDetail.node.content || nodeDetail.node.sublabel}
                  </p>
                </div>
              ) : null}
            </div>

            {/* Memory References (Source Provenance) */}
            <div>
              <div className="mb-1.5 flex items-center gap-1.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
                <FileText className="size-3" aria-hidden="true" />
                <span>Memory references ({nodeDetail.references.length})</span>
              </div>
              {nodeDetail.references.length === 0 ? (
                <p className="font-mono text-3xs text-cd-faint">
                  Anchor node (no upstream source reference).
                </p>
              ) : (
                <div className="space-y-1.5">
                  {nodeDetail.references.map((refItem, idx) => (
                    <div
                      key={`${refItem.pathOrId}-${idx}`}
                      className="rounded-lg border border-cd-line bg-cd-bg/60 p-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-3xs font-semibold text-cd-text uppercase">
                          {refItem.kind} · {refItem.title}
                        </span>
                        {refItem.href ? (
                          <Link
                            href={refItem.href}
                            className="shrink-0 font-mono text-3xs text-cd-muted no-underline hover:text-cd-text"
                          >
                            Open →
                          </Link>
                        ) : null}
                      </div>
                      <p className="mt-1 max-h-24 overflow-y-auto text-xs whitespace-pre-wrap text-cd-muted">
                        {refItem.excerpt}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Linked Nodes (How it is linked) */}
            <div>
              <div className="mb-1.5 flex items-center gap-1.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
                <Link2 className="size-3" aria-hidden="true" />
                <span>How it is linked ({nodeDetail.links.length})</span>
              </div>
              {groupedLinks.length === 0 ? (
                <p className="font-mono text-3xs text-cd-faint">
                  No active links on this node.
                </p>
              ) : (
                <div className="space-y-2">
                  {groupedLinks.map(([edgeType, items]) => (
                    <div key={edgeType}>
                      <div className="mb-1 font-mono text-3xs text-cd-faint uppercase">
                        {edgeType.replace(/_/g, " ")} ({items.length})
                      </div>
                      <div className="space-y-1">
                        {items.map((link, idx) => (
                          <button
                            key={`${link.node.id}-${idx}`}
                            type="button"
                            onClick={() => {
                              void loadNodeDetail(link.node.id);
                              canvasRef.current?.focusNode(link.node.id);
                            }}
                            className="flex w-full items-center justify-between gap-2 rounded-lg border border-cd-line/70 bg-cd-bg/50 px-2.5 py-1.5 text-left transition-colors hover:border-cd-text hover:bg-cd-surface-2"
                          >
                            <div className="min-w-0">
                              <div className="truncate text-xs font-medium text-cd-text">
                                {link.direction === "outbound" ? "→ " : "← "}
                                {link.node.label}
                              </div>
                              <div className="truncate font-mono text-3xs text-cd-muted">
                                {link.label}
                              </div>
                            </div>
                            <ArrowRight
                              className="size-3 shrink-0 text-cd-faint"
                              aria-hidden="true"
                            />
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </>
  );
}
