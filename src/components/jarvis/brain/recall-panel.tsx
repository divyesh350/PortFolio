import { cn } from "@/lib/cn";
import { Loader2, Sparkles, X } from "lucide-react";
import { QUICK_RECALLS } from "./brain-model";
import type { BrainWorkspace } from "./use-brain-workspace";
export default function RecallPanel({
  selectedNodeId,
  ragResult,
  nodeDetail,
  graph,
  setSelectedNodeId,
  setNodeDetail,
  detailLoading,
  setRagResult,
  loadNodeDetail,
  canvasRef,
  setMobilePane,
  handleRetrieve,
  ragQuery,
  setRagQuery,
  ragLoading,
}: BrainWorkspace) {
  return (
    <>
      <div className="jv-hud-composer pointer-events-none absolute inset-x-3 bottom-4 z-20 flex flex-col items-center gap-2 lg:right-[336px] lg:left-[284px]">
        {selectedNodeId && !ragResult
          ? (() => {
              const activeNode =
                nodeDetail?.node ??
                graph?.nodes.find((n) => n.id === selectedNodeId) ??
                null;
              if (!activeNode) return null;
              const memoryText =
                activeNode.content ||
                activeNode.sublabel ||
                nodeDetail?.references[0]?.excerpt ||
                null;
              return (
                <div className="pointer-events-auto w-full max-w-[580px] rounded-xl border border-cd-line-strong bg-cd-surface/90 p-3 text-xs backdrop-blur-md">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
                        {activeNode.nodeType} · {activeNode.category}
                      </span>
                      <span className="truncate font-semibold text-cd-text">
                        {activeNode.label}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {activeNode.sourceType ? (
                        <span className="font-mono text-3xs text-cd-faint uppercase">
                          {activeNode.sourceType}
                        </span>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedNodeId(null);
                          setNodeDetail(null);
                        }}
                        className="text-cd-muted hover:text-cd-text"
                        aria-label="Close node memory card"
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                  </div>
                  {detailLoading && !memoryText ? (
                    <div className="flex items-center gap-1.5 py-1 font-mono text-3xs text-cd-muted">
                      <Loader2
                        className="size-3 animate-spin"
                        aria-hidden="true"
                      />
                      <span>Loading node memory…</span>
                    </div>
                  ) : memoryText ? (
                    <p className="max-h-28 overflow-y-auto rounded-lg border border-cd-line/70 bg-cd-bg/65 p-2 leading-relaxed whitespace-pre-wrap text-cd-text-soft">
                      {memoryText}
                    </p>
                  ) : (
                    <p className="font-mono text-3xs text-cd-faint">
                      Anchor node ·{" "}
                      {nodeDetail?.links.length ?? activeNode.degree ?? 0}{" "}
                      linked nodes in inspector.
                    </p>
                  )}
                  {activeNode.tags?.length ? (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {activeNode.tags.slice(0, 6).map((tag) => (
                        <span
                          key={tag}
                          className="rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-muted"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })()
          : null}

        {ragResult ? (
          <div className="pointer-events-auto w-full max-w-[580px] rounded-xl border border-cd-line-strong bg-cd-surface/90 p-3 text-xs backdrop-blur-md">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
                Hybrid RAG · {ragResult.results.length} matches for “
                {ragResult.query}”
              </span>
              <button
                type="button"
                onClick={() => setRagResult(null)}
                className="text-cd-muted hover:text-cd-text"
                aria-label="Dismiss RAG results"
              >
                <X className="size-3.5" />
              </button>
            </div>
            {ragResult.results.length === 0 ? (
              <p className="py-1 font-mono text-3xs text-cd-faint">
                No matching chunks above cosine floor.
              </p>
            ) : (
              <div className="grid max-h-36 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
                {ragResult.results.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      void loadNodeDetail(r.nodeId);
                      canvasRef.current?.focusNode(r.nodeId);
                      setMobilePane("inspect");
                    }}
                    className={cn(
                      "flex flex-col gap-0.5 rounded-lg border px-2.5 py-1.5 text-left transition-colors",
                      selectedNodeId === r.nodeId
                        ? "border-cd-ok bg-cd-ok/15"
                        : "border-cd-line bg-cd-bg/60 hover:border-cd-text",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-cd-text">
                        {r.title || r.category}
                      </span>
                      <span className="shrink-0 font-mono text-3xs text-cd-ok">
                        {r.score.toFixed(2)}
                      </span>
                    </div>
                    <span className="line-clamp-1 font-mono text-3xs text-cd-muted">
                      {r.content}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}

        <div className="pointer-events-auto flex flex-wrap justify-center gap-1.5">
          {QUICK_RECALLS.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => void handleRetrieve(q)}
              className="rounded-full border border-cd-line bg-cd-surface/80 px-2.5 py-1 font-mono text-3xs tracking-wider text-cd-text uppercase backdrop-blur-md transition-colors hover:border-cd-text"
            >
              {q.length > 28 ? `${q.slice(0, 26)}…` : q}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleRetrieve(ragQuery);
          }}
          className="pointer-events-auto flex w-full max-w-[580px] gap-2"
        >
          <input
            type="text"
            value={ragQuery}
            onChange={(e) => setRagQuery(e.target.value)}
            placeholder="Recall Brain memory… e.g. what projects use FastAPI?"
            autoComplete="off"
            className="min-w-0 flex-1 rounded-xl border border-cd-line bg-cd-surface/85 px-3.5 py-2.5 font-mono text-xs text-cd-text backdrop-blur-md outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <button
            type="submit"
            disabled={ragLoading || !ragQuery.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-cd-btn-bg px-4 py-2.5 text-xs font-semibold text-cd-btn-ink transition-colors hover:bg-cd-btn-bg-hover disabled:opacity-50"
          >
            {ragLoading ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="size-3.5" aria-hidden="true" />
            )}
            <span>Recall</span>
          </button>
        </form>
      </div>
    </>
  );
}
