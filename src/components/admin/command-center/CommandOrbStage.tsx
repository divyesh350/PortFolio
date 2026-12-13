"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Brain, Mic, Search, Send } from "lucide-react";
import { ArtifactsRing, type StarterId } from "./ArtifactsRing";
import type { OrbJob } from "@/hooks/use-job-orb-stream";
import { OrbJobNodes } from "./OrbJobNodes";
import type { ArtifactCard } from "./types";
import type { GlobeVisualState } from "@/components/admin/brain/particle-globe";

const ParticleGlobe = dynamic(
  () =>
    import("@/components/admin/brain/particle-globe").then(
      (m) => m.ParticleGlobe,
    ),
  {
    ssr: false,
    loading: () => (
      <div className="size-full animate-pulse rounded-full bg-cd-surface-2" />
    ),
  },
);

const PILLS_TENANT = ["All", "HTML", "Report", "Prep Kit", "Dossier", "Vault"];
const PILLS_HQ = ["All", "Fleet", "Storage", "MRR", "Audit", "Report"];

interface CommandOrbStageProps {
  artifacts: ArtifactCard[];
  onSelectArtifact: (a: ArtifactCard) => void;
  onSelectJob?: (job: OrbJob) => void;
  orbJobs?: OrbJob[];
  globeVisualState?: GlobeVisualState;
  hqMode?: boolean;
  secondBrainHref?: string;
  chatHref?: string;
}

export function CommandOrbStage({
  artifacts,
  onSelectArtifact,
  onSelectJob,
  orbJobs = [],
  globeVisualState = "idle",
  hqMode = false,
  secondBrainHref = "/admin/brain",
  chatHref = "/admin/chat",
}: CommandOrbStageProps) {
  const router = useRouter();
  const [filter, setFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("All");
  const [prompt, setPrompt] = useState("");
  const stateRef = useRef<GlobeVisualState>(globeVisualState);
  useEffect(() => {
    stateRef.current = globeVisualState;
  }, [globeVisualState]);

  const submitPrompt = (e: FormEvent) => {
    e.preventDefault();
    const clean = prompt.trim();
    if (!clean) return;
    router.push(`${chatHref}?prompt=${encodeURIComponent(clean)}`);
  };

  const onStarter = (id: StarterId) => {
    if (id === "dossier" || id === "router") router.push(secondBrainHref);
    else if (id === "brief")
      router.push(
        `${chatHref}?prompt=${encodeURIComponent("Generate my morning brief")}`,
      );
    else
      document
        .getElementById("widget-skills_deck")
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  return (
    <div className="relative flex min-h-115 flex-col items-center justify-center gap-4 overflow-visible">
      <div
        className="pointer-events-none absolute inset-0 rounded-sm"
        style={{
          background:
            "radial-gradient(circle at 50% 45%, var(--color-cd-surface-2) 0%, transparent 65%)",
        }}
        aria-hidden
      />
      <div className="relative aspect-square w-full max-w-110">
        <ArtifactsRing
          artifacts={artifacts}
          filter={filter}
          typeFilter={typeFilter}
          onSelect={onSelectArtifact}
          onStarter={onStarter}
        />
        <div
          className="absolute top-1/2 left-1/2 size-50 -translate-1/2 overflow-hidden md:size-65"
          data-globe-state={globeVisualState}
        >
          <Link href={secondBrainHref} className="block size-full">
            <ParticleGlobe
              className="size-full"
              maxDpr={1.5}
              particleCount={2200}
              fitSquare
              pauseWhenHidden
              stateRef={stateRef}
            />
          </Link>
        </div>
        <OrbJobNodes jobs={orbJobs} onSelectJob={onSelectJob} />
      </div>

      <div className="relative flex w-full max-w-xl flex-col gap-2">
        <form onSubmit={submitPrompt} className="flex items-center gap-2">
          <Link
            href={secondBrainHref}
            className="flex shrink-0 items-center gap-1 rounded-sm border border-line px-2 py-1 text-3xs tracking-wide whitespace-nowrap uppercase"
          >
            <Brain className="size-3" /> Second Brain ↗
          </Link>
          <Link
            href={chatHref}
            className="flex shrink-0 items-center gap-1 rounded-sm border border-line px-2 py-1 text-3xs tracking-wide whitespace-nowrap uppercase"
          >
            <Mic className="size-3" /> Live Voice
          </Link>
          <input
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Ask JARVIS, open a site, or type /skill..."
            className="min-w-0 flex-1 rounded-sm border border-line bg-bg px-2 py-1 font-mono text-xs text-ink"
          />
          <button
            type="submit"
            aria-label="Send prompt"
            className="rounded-sm border border-line p-1.5 text-ink-soft hover:text-ink"
          >
            <Send className="size-3" />
          </button>
        </form>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <label className="flex items-center gap-1 rounded-sm border border-line px-2 py-1">
            <Search className="size-3 text-ink-soft" />
            <input
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter artifacts…"
              className="w-36 bg-transparent font-mono text-xs text-ink outline-none"
            />
          </label>
          {(hqMode ? PILLS_HQ : PILLS_TENANT).map((pill) => (
            <button
              key={pill}
              type="button"
              className={`rounded-sm border px-2 py-1 text-3xs tracking-wide uppercase ${
                typeFilter === pill
                  ? "border-ink text-ink"
                  : "border-line text-ink-soft"
              }`}
              onClick={() => setTypeFilter(pill)}
            >
              {pill}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
