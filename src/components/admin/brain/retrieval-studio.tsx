/**
 * @file retrieval-studio.tsx
 * @description Retrieve tab — query input, pipeline visualization, results list.
 *              Calls /api/admin/brain/retrieve and drives neural sphere animation.
 *
 * @responsibilities
 * - Query input with Owner/Recruiter toggle and top-k select
 * - Example query chips
 * - 6-step pipeline visualization with real timings
 * - Results list with similarity bars, category tags, public/private badges
 * - Click result → highlight corresponding particle in neural sphere
 *
 * @dependencies
 * - react: useState, useRef, useEffect, useCallback
 * - lucide-react: Search, Zap, Filter, ExternalLink
 * - src/components/ui/button, input, select, badge, card
 *
 * @usedBy
 * - src/components/admin/brain/brain-workspace.tsx
 *
 * @author Divyesh
 * @created 2026-12-14
 */

"use client";

import { useCallback, useRef, useState } from "react";
import { Search, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";

interface RetrievalResult {
  rank: number;
  id: string;
  title: string;
  content: string;
  category: string;
  similarity: number;
  rrfScore: number;
  isPublic: boolean;
}

interface PipelineStep {
  name: string;
  detail: string;
  ms: number;
}

interface RetrievalResponse {
  success: boolean;
  query: string;
  rewrittenQuery: string;
  topK: number;
  view: "owner" | "recruiter";
  pipeline: {
    steps: PipelineStep[];
    totalMs: number;
  };
  results: {
    vectorCount: number;
    lexicalCount: number;
    fusedCount: number;
    keptCount: number;
    compressedTokens: number;
    compressedText: string;
    chunks: RetrievalResult[];
  };
  error?: string;
}

const EXAMPLE_QUERIES = [
  "What are my strongest skills?",
  "Tell me about Mezudion Technologies",
  "How does inbox triage work?",
  "What is my loan payoff plan?",
  "Summarize my career goals",
  "Show me habits for this week",
];

export function RetrievalStudio({
  onParticleSelect,
}: {
  onParticleSelect: (memoryId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [view, setView] = useState<"owner" | "recruiter">("owner");
  const [topK, setTopK] = useState(5);
  const [response, setResponse] = useState<RetrievalResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeStage, setActiveStage] = useState(-1);
  const [stageProgress, setStageProgress] = useState<Record<number, number>>(
    {},
  );
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null);
  const pipelineStepsRef = useRef<PipelineStep[]>([]);

  const runRetrieval = useCallback(async () => {
    if (!query.trim() || loading) return;

    setLoading(true);
    setResponse(null);
    setActiveStage(-1);
    setStageProgress({});
    setSelectedResultId(null);

    try {
      const res = await fetch("/api/admin/brain/retrieve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: query.trim(), topK, view }),
      });

      const data: RetrievalResponse = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.error || "Retrieval failed");
      }

      setResponse(data);
      pipelineStepsRef.current = data.pipeline.steps;

      // Animate pipeline stages
      for (let i = 0; i < data.pipeline.steps.length; i++) {
        setActiveStage(i);
        setStageProgress((prev) => ({ ...prev, [i]: 0 }));

        // Simulate progress
        await new Promise((resolve) => {
          let progress = 0;
          const interval = setInterval(
            () => {
              progress += 15;
              if (progress >= 100) {
                clearInterval(interval);
                setStageProgress((prev) => ({ ...prev, [i]: 100 }));
                resolve(null);
              } else {
                setStageProgress((prev) => ({ ...prev, [i]: progress }));
              }
            },
            (data.pipeline.steps[i]?.ms ?? 100) / 6,
          );
        });
      }

      setActiveStage(data.pipeline.steps.length);

      // Trigger neural sphere animation
      const sphere = (
        window as Window & {
          __NEURAL_SPHERE__?: {
            runPipeline: (
              vectorIndices: number[],
              lexicalIndices: number[],
              fusedIndices: number[],
              keptIndices: number[],
            ) => void;
          };
        }
      ).__NEURAL_SPHERE__;
      if (sphere) {
        const vectorIndices = Array.from(
          { length: data.results.vectorCount },
          (_, i) => i,
        );
        const lexicalIndices = Array.from(
          { length: data.results.lexicalCount },
          (_, i) => i + data.results.vectorCount,
        );
        const fusedIndices = Array.from(
          { length: data.results.fusedCount },
          (_, i) => i,
        );
        const keptIndices = data.results.chunks.map((_, i) => i);

        sphere.runPipeline(
          vectorIndices,
          lexicalIndices,
          fusedIndices,
          keptIndices,
        );
      }
    } catch (err) {
      console.error("[RetrievalStudio] Retrieval failed:", err);
    } finally {
      setLoading(false);
    }
  }, [query, topK, view, loading]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      runRetrieval();
    }
  };

  const handleExampleClick = (q: string) => {
    setQuery(q);
    runRetrieval();
  };

  const handleResultClick = (result: RetrievalResult) => {
    setSelectedResultId(result.id);
    onParticleSelect(result.id);
  };

  return (
    <div className="h-full space-y-4 overflow-y-auto p-1 pr-4">
      {/* Query Input */}
      <Card className="border-line bg-cd-surface/60 p-4">
        <div className="space-y-3">
          <div className="flex gap-2">
            <label htmlFor="retrieval-query" className="sr-only">
              Ask your brain
            </label>
            <div className="relative flex-1">
              <Search
                className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-mute"
                aria-hidden="true"
              />
              <Input
                id="retrieval-query"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Ask your brain…"
                className="h-10 rounded-lg border-line bg-surface/80 pr-4 pl-10 font-mono text-xs"
                disabled={loading}
              />
            </div>
            <Button
              type="button"
              onClick={runRetrieval}
              disabled={loading || !query.trim()}
              className="h-10 shrink-0 bg-cd-btn-bg px-4 font-mono text-xs font-bold text-bg uppercase hover:opacity-90 disabled:opacity-50"
            >
              {loading ? "Retrieving…" : "Retrieve"}
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="seg" role="group" aria-label="View mode">
              <button
                type="button"
                className={cn(
                  "rounded-l-lg border border-line px-3 py-1.5 font-mono text-xs",
                  view === "owner"
                    ? "bg-ink font-bold text-cd-btn-ink"
                    : "bg-surface text-mute hover:text-ink",
                )}
                onClick={() => setView("owner")}
              >
                Owner view
              </button>
              <button
                type="button"
                className={cn(
                  "rounded-r-lg border border-line px-3 py-1.5 font-mono text-xs",
                  view === "recruiter"
                    ? "bg-ink font-bold text-cd-btn-ink"
                    : "bg-surface text-mute hover:text-ink",
                )}
                onClick={() => setView("recruiter")}
              >
                Recruiter view
              </button>
            </div>

            <select
              value={String(topK)}
              onChange={(e) => setTopK(Number(e.target.value))}
              className="h-9 w-[130px] rounded-lg border-line bg-surface/80 px-3 py-2 font-mono text-xs text-ink outline-hidden focus:border-ink"
            >
              <option value="4">top-k 4</option>
              <option value="5">top-k 5</option>
              <option value="8">top-k 8</option>
              <option value="10">top-k 10</option>
            </select>
          </div>

          {/* Example queries */}
          <div className="flex flex-wrap gap-1.5">
            {EXAMPLE_QUERIES.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => handleExampleClick(q)}
                disabled={loading}
                className="rounded-full border border-line bg-surface/80 px-2.5 py-1 font-mono text-2xs text-mute transition hover:border-ink/40 hover:text-ink disabled:opacity-50"
              >
                {q}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {/* Pipeline Visualization */}
      {response && (
        <Card className="border-line bg-cd-surface/60 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-display text-sm font-bold tracking-wide text-ink uppercase">
              Retrieval Pipeline
            </h3>
            <span className="font-mono text-2xs text-mute">
              {response.pipeline.totalMs}ms total
            </span>
          </div>

          <div className="space-y-2">
            {response.pipeline.steps.map((step, idx) => {
              const isComplete = idx < activeStage;
              const isActive = idx === activeStage;
              const progress = stageProgress[idx] ?? (isComplete ? 100 : 0);

              return (
                <div
                  key={idx}
                  className={cn(
                    "pl relative",
                    isComplete
                      ? "opacity-100"
                      : isActive
                        ? "opacity-100"
                        : "opacity-50",
                  )}
                >
                  <div className="mb-1 flex items-center gap-2">
                    <span
                      className={cn(
                        "size-2 shrink-0 rounded-full border",
                        isComplete
                          ? "border-ink bg-ink"
                          : isActive
                            ? "animate-pulse border-ink"
                            : "border-line bg-transparent",
                      )}
                    />
                    <span className="font-mono text-xs text-ink">
                      {step.name}
                    </span>
                    <span className="ml-auto font-mono text-2xs text-mute">
                      {step.detail}
                    </span>
                    {step.ms > 0 && (
                      <span className="font-mono text-2xs text-mute">
                        {step.ms}ms
                      </span>
                    )}
                  </div>
                  <div className="ml-5 h-1.5 overflow-hidden rounded-full bg-line">
                    <div
                      className="h-full bg-ink transition-all duration-300 ease-out"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                </div>
              );
            })}

            {/* Context packed bar */}
            <div className="border-t border-line pt-2">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="font-mono text-xs text-ink">
                  Context sent to model
                </span>
                <span className="font-mono text-2xs text-mute">
                  {response.results.compressedTokens} / 450 tokens
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-line">
                <div
                  className="h-full bg-arc transition-all duration-500"
                  style={{
                    width: `${Math.min(100, (response.results.compressedTokens / 450) * 100)}%`,
                  }}
                />
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* Results */}
      {response && (
        <Card className="border-line bg-cd-surface/60 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-display text-sm font-bold tracking-wide text-ink uppercase">
              Results ({response.results.keptCount})
            </h3>
            <div className="flex items-center gap-1.5 font-mono text-2xs text-mute">
              <span>{response.results.vectorCount} vec</span>
              <span>·</span>
              <span>{response.results.lexicalCount} lex</span>
              <span>·</span>
              <span>{response.results.fusedCount} fused</span>
              <span>·</span>
              <span>{response.results.keptCount} kept</span>
            </div>
          </div>

          {response.results.chunks.length === 0 ? (
            <div className="py-8 text-center font-mono text-xs text-mute">
              No chunk cleared the 0.68 floor
              {view === "recruiter" ? " in the public set" : ""}. JARVIS will
              say it doesn&apos;t know instead of guessing.
            </div>
          ) : (
            <div className="max-h-[400px] space-y-2 overflow-y-auto pr-2">
              {response.results.chunks.map((chunk) => (
                <div
                  key={chunk.id}
                  onClick={() => handleResultClick(chunk)}
                  className={cn(
                    "res cursor-pointer rounded-lg border p-3 transition",
                    selectedResultId === chunk.id
                      ? "border-ink/60 bg-ink/5"
                      : "border-line bg-surface/50 hover:border-ink/30",
                  )}
                >
                  <div className="mb-1 flex items-start justify-between gap-2">
                    <span className="min-w-0 flex-1 truncate font-bold text-ink">
                      {chunk.rank}. {chunk.title}
                    </span>
                    <span className="shrink-0 font-mono text-xs text-ink">
                      {chunk.similarity.toFixed(2)}
                    </span>
                  </div>
                  <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-line">
                    <div
                      className="h-full bg-ink transition-all duration-500"
                      style={{ width: `${chunk.similarity * 100}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge
                      tone={chunk.isPublic ? "default" : "muted"}
                      className="px-2 py-0.5 text-2xs"
                    >
                      {chunk.isPublic ? "Public AI" : "Private Only"}
                    </Badge>
                    <Badge tone="signal" className="px-2 py-0.5 text-2xs">
                      {chunk.category}
                    </Badge>
                    <Badge tone="signal" className="px-2 py-0.5 text-2xs">
                      RRF: {chunk.rrfScore.toFixed(4)}
                    </Badge>
                  </div>
                  <p className="mt-2 line-clamp-2 text-xs text-ink-soft">
                    {chunk.content}
                  </p>
                </div>
              ))}
            </div>
          )}

          {response.results.compressedText && (
            <details className="group mt-4">
              <summary className="flex cursor-pointer items-center gap-1.5 font-mono text-xs text-mute">
                <ChevronRight className="size-3 transition-transform group-open:rotate-90" />
                View packed context block
              </summary>
              <pre className="mt-2 max-h-40 overflow-auto rounded-lg border border-line bg-bg p-3 font-mono text-2xs whitespace-pre-wrap text-ink-soft">
                {response.results.compressedText}
              </pre>
            </details>
          )}
        </Card>
      )}
    </div>
  );
}
