/**
 * @file retrieval-studio.tsx
 * @description Retrieve tab — hybrid RAG query UI aligned with jarvis-brain-rag.html reference.
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import type { NeuralSphereApi } from "./neural-sphere";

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
    vectorCandidateIds?: string[];
    lexicalCandidateIds?: string[];
    chunks: RetrievalResult[];
  };
  error?: string;
}

const EXAMPLE_QUERIES = [
  "What are my strongest skills?",
  "Tell me about Mezudion",
  "How does inbox triage work?",
  "What is my loan payoff plan?",
];

const PIPELINE_LABELS = [
  "Query rewrite",
  "Vector search",
  "Lexical search",
  "Fuse",
  "Similarity floor",
  "Pack context",
] as const;

function getSphereApi(): NeuralSphereApi | undefined {
  return (window as Window & { __NEURAL_SPHERE__?: NeuralSphereApi })
    .__NEURAL_SPHERE__;
}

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
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null);
  const busyRef = useRef(false);
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  const setViewAndBroadcast = (next: "owner" | "recruiter") => {
    setView(next);
    window.dispatchEvent(
      new CustomEvent("brain:retrieve-view", { detail: { view: next } }),
    );
  };

  useEffect(() => {
    return () => {
      timersRef.current.forEach(clearTimeout);
    };
  }, []);

  useEffect(() => {
    const onMemory = (e: Event) => {
      const id = (e as CustomEvent<{ memoryId: string }>).detail?.memoryId;
      if (id) setSelectedResultId(id);
    };
    window.addEventListener("brain:memory-select", onMemory);
    return () => window.removeEventListener("brain:memory-select", onMemory);
  }, []);

  const runRetrieval = useCallback(
    async (overrideQuery?: string) => {
      const q = (overrideQuery ?? query).trim();
      if (!q || loading || busyRef.current) return;

      busyRef.current = true;
      setLoading(true);
      setResponse(null);
      setActiveStage(-1);
      setSelectedResultId(null);
      getSphereApi()?.clearMarks();
      timersRef.current.forEach(clearTimeout);
      timersRef.current = [];

      try {
        const res = await fetch("/api/admin/brain/retrieve", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: q, topK, view }),
        });

        const data: RetrievalResponse = await res.json();

        if (!res.ok || !data.success) {
          throw new Error(data.error || "Retrieval failed");
        }

        const steps = data.pipeline.steps;
        const animateStage = (index: number) => {
          setActiveStage(index);
          if (index >= steps.length) {
            const kept = data.results.chunks.map((c) => ({
              memoryId: c.id,
              similarity: c.similarity,
              title: c.title,
            }));
            getSphereApi()?.applyRetrievalMarks({
              vectorMemoryIds: data.results.vectorCandidateIds ?? [],
              lexicalMemoryIds: data.results.lexicalCandidateIds ?? [],
              kept,
            });
            setResponse(data);
            busyRef.current = false;
            setLoading(false);
            return;
          }
          const delay = Math.max(80, steps[index]?.ms ?? 120);
          timersRef.current.push(
            setTimeout(() => animateStage(index + 1), delay),
          );
        };

        animateStage(0);
      } catch (err) {
        console.error("[RetrievalStudio] Retrieval failed:", err);
        busyRef.current = false;
        setLoading(false);
      }
    },
    [query, topK, view, loading],
  );

  const handleResultClick = (result: RetrievalResult) => {
    setSelectedResultId(result.id);
    onParticleSelect(result.id);
    getSphereApi()?.applyRetrievalMarks({
      vectorMemoryIds: response?.results.vectorCandidateIds ?? [],
      lexicalMemoryIds: response?.results.lexicalCandidateIds ?? [],
      kept:
        response?.results.chunks.map((c) => ({
          memoryId: c.id,
          similarity: c.similarity,
          title: c.title,
        })) ?? [],
      selectedMemoryId: result.id,
    });
  };

  const steps = response?.pipeline.steps ?? [];
  const showCtx = activeStage >= steps.length && response !== null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3.5">
      <div className="flex gap-2">
        <label htmlFor="retrieval-query" className="sr-only">
          Ask your brain
        </label>
        <input
          id="retrieval-query"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void runRetrieval();
          }}
          placeholder="Ask your brain…"
          disabled={loading}
          className="min-w-0 flex-1 rounded-lg border border-cd-line bg-cd-surface px-2.5 py-2 font-mono text-xs outline-hidden focus:border-cd-text"
        />
        <button
          type="button"
          onClick={() => void runRetrieval()}
          disabled={loading || !query.trim()}
          className="shrink-0 rounded-lg border border-cd-text bg-cd-text px-3 py-2 font-mono text-xs font-bold text-cd-bg disabled:opacity-50"
        >
          {loading ? "…" : "Retrieve"}
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex overflow-hidden rounded-lg border border-cd-line">
          <button
            type="button"
            className={cn(
              "px-3 py-1.5 font-mono text-xs",
              view === "owner"
                ? "bg-cd-text text-cd-bg"
                : "text-cd-muted hover:text-cd-text",
            )}
            onClick={() => setViewAndBroadcast("owner")}
          >
            Owner view
          </button>
          <button
            type="button"
            className={cn(
              "border-l border-cd-line px-3 py-1.5 font-mono text-xs",
              view === "recruiter"
                ? "bg-cd-text text-cd-bg"
                : "text-cd-muted hover:text-cd-text",
            )}
            onClick={() => setViewAndBroadcast("recruiter")}
          >
            Recruiter view
          </button>
        </div>
        <select
          value={String(topK)}
          onChange={(e) => setTopK(Number(e.target.value))}
          className="h-9 rounded-lg border border-cd-line bg-cd-surface px-2 font-mono text-xs text-cd-text"
        >
          <option value="4">top-k 4</option>
          <option value="5">top-k 5</option>
          <option value="8">top-k 8</option>
        </select>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {EXAMPLE_QUERIES.map((ex) => (
          <button
            key={ex}
            type="button"
            disabled={loading}
            onClick={() => {
              setQuery(ex);
              void runRetrieval(ex);
            }}
            className="rounded-full border border-cd-line px-2 py-1 font-mono text-2xs text-cd-muted normal-case hover:border-cd-text hover:text-cd-text disabled:opacity-50"
          >
            {ex}
          </button>
        ))}
      </div>

      {(loading || steps.length > 0) && (
        <div className="space-y-1">
          {PIPELINE_LABELS.map((label, i) => {
            const step = steps[i];
            const done = i < activeStage;
            const act = i === activeStage && loading;
            return (
              <div
                key={label}
                className={cn(
                  "grid grid-cols-[18px_1fr_auto] items-center gap-2 border-b border-cd-line py-1.5 text-xs",
                  !done && !act && "opacity-50",
                )}
              >
                <span
                  className={cn(
                    "size-2 rounded-full border border-cd-muted",
                    done && "border-cd-text bg-cd-text",
                    act && "animate-pulse border-cd-text",
                  )}
                />
                <div>
                  <span className="text-cd-text">{label}</span>
                  {step?.detail && (
                    <small className="mt-0.5 block font-mono text-2xs text-cd-muted">
                      {step.detail}
                    </small>
                  )}
                </div>
                <span className="font-mono text-2xs text-cd-muted">
                  {done && step?.ms ? `${step.ms} ms` : ""}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {showCtx && response && (
        <div className="rounded-lg border border-cd-line p-3">
          <div className="mb-1 flex items-center justify-between gap-2 font-mono text-2xs text-cd-muted uppercase">
            <span>Context sent to model</span>
            <span>{response.results.compressedTokens} / 450</span>
          </div>
          <div className="h-1 overflow-hidden rounded-sm bg-cd-line">
            <ContextTokenBar tokens={response.results.compressedTokens} />
          </div>
        </div>
      )}

      {response && activeStage >= steps.length && (
        <div className="flex flex-col gap-2">
          {response.results.chunks.length === 0 ? (
            <div className="rounded-lg border border-cd-line p-4 text-center font-mono text-xs text-cd-muted">
              No chunk cleared the 0.68 floor
              {view === "recruiter" ? " in the public set" : ""}. JARVIS will
              say it doesn&apos;t know instead of guessing.
            </div>
          ) : (
            response.results.chunks.map((chunk) => (
              <button
                key={chunk.id}
                type="button"
                onClick={() => handleResultClick(chunk)}
                className={cn(
                  "rounded-lg border border-cd-line p-3 text-left transition",
                  selectedResultId === chunk.id
                    ? "border-cd-text bg-cd-surface"
                    : "bg-cd-surface/40 hover:border-cd-text/50",
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <b className="min-w-0 flex-1 text-sm text-cd-text">
                    {chunk.rank}. {chunk.title}
                  </b>
                  <span className="shrink-0 font-mono text-xs text-cd-muted">
                    {chunk.similarity.toFixed(2)}
                  </span>
                </div>
                <div className="mt-1.5 h-1 overflow-hidden rounded-sm bg-cd-line">
                  <div
                    className="h-full bg-cd-text transition-all"
                    style={{ width: `${chunk.similarity * 100}%` }}
                  />
                </div>
                <div className="mt-2 flex flex-wrap gap-1">
                  <span className="rounded-full border border-cd-line px-2 py-0.5 font-mono text-2xs text-cd-muted uppercase">
                    {chunk.isPublic ? "public" : "private"}
                  </span>
                  <span className="rounded-full border border-cd-line px-2 py-0.5 font-mono text-2xs text-cd-muted uppercase">
                    {chunk.category}
                  </span>
                </div>
                <p
                  className={cn(
                    "mt-2 text-xs text-cd-muted",
                    selectedResultId === chunk.id ? "line-clamp-4" : "hidden",
                  )}
                >
                  {chunk.content}
                </p>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function ContextTokenBar({ tokens }: { tokens: number }) {
  const width = Math.min(100, tokens / 4.5);
  return (
    <div
      className="h-full bg-cd-text transition-all duration-500"
      style={{ width: `${width}%` }}
    />
  );
}
