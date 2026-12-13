"use client";

import { memo, useState } from "react";
import {
  BookOpen,
  FileText,
  Sparkles,
  Sunrise,
  type LucideIcon,
} from "lucide-react";
import type { ArtifactCard } from "./types";

interface ArtifactsRingProps {
  artifacts: ArtifactCard[];
  filter: string;
  typeFilter: string;
  onSelect: (artifact: ArtifactCard) => void;
  onStarter?: (id: StarterId) => void;
}

export type StarterId = "dossier" | "router" | "brief" | "skills";

const STARTERS: Array<{ id: StarterId; label: string; icon: LucideIcon }> = [
  { id: "dossier", label: "Master Dossier", icon: BookOpen },
  { id: "router", label: "JARVIS.md Router", icon: FileText },
  { id: "brief", label: "Generate Morning Brief", icon: Sunrise },
  { id: "skills", label: "Explore Skills", icon: Sparkles },
];

export const ARTIFACT_TYPE_MAP: Record<string, string[]> = {
  HTML: ["html", "micro_app"],
  Report: ["report", "markdown"],
  "Prep Kit": ["prep_kit"],
  Dossier: ["dossier"],
  Vault: ["pdf", "image"],
};

const MAX_NODES = 10;
const ORBIT = 192;
const VIEW = 440;

function relativeTime(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.max(0, Math.round(diff / 60000));
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  return hrs < 48 ? `${hrs}h ago` : `${Math.round(hrs / 24)}d ago`;
}

function position(index: number, total: number) {
  const angle = (2 * Math.PI * index) / total - Math.PI / 2;
  return {
    left: `${((VIEW / 2 + ORBIT * Math.cos(angle)) / VIEW) * 100}%`,
    top: `${((VIEW / 2 + ORBIT * Math.sin(angle)) / VIEW) * 100}%`,
  };
}

function ArtifactsRingImpl({
  artifacts,
  filter,
  typeFilter,
  onSelect,
  onStarter,
}: ArtifactsRingProps) {
  const [hovered, setHovered] = useState<string | null>(null);
  const q = filter.trim().toLowerCase();
  const filtered = artifacts.filter((a) => {
    if (q && !a.title.toLowerCase().includes(q)) return false;
    if (typeFilter === "All") return true;
    return ARTIFACT_TYPE_MAP[typeFilter]?.includes(a.kind) ?? true;
  });
  const ring = filtered.slice(0, MAX_NODES);
  const showStarters = artifacts.length === 0;

  return (
    <div className="absolute inset-0">
      <svg
        viewBox={`0 0 ${VIEW} ${VIEW}`}
        className="pointer-events-none absolute inset-0 size-full"
        aria-hidden
      >
        <circle
          cx={VIEW / 2}
          cy={VIEW / 2}
          r={148}
          fill="none"
          className="stroke-line"
          strokeWidth={1}
        />
        <circle
          cx={VIEW / 2}
          cy={VIEW / 2}
          r={ORBIT}
          fill="none"
          className="stroke-line-strong"
          strokeWidth={1}
        />
      </svg>
      {showStarters
        ? STARTERS.map((s, i) => {
            const Icon = s.icon;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => onStarter?.(s.id)}
                className="bg-cd-surface-1/90 absolute flex max-w-32 -translate-1/2 items-center gap-1 rounded-sm border border-line px-2 py-1 text-3xs tracking-wide uppercase hover:border-line-strong"
                style={position(i, STARTERS.length)}
              >
                <Icon className="size-3 shrink-0" />
                <span className="truncate">{s.label}</span>
              </button>
            );
          })
        : ring.map((artifact, index) => (
            <div
              key={artifact.id}
              className="absolute -translate-1/2"
              style={position(index, ring.length)}
              onMouseEnter={() => setHovered(artifact.id)}
              onMouseLeave={() => setHovered(null)}
            >
              <button
                type="button"
                onClick={() => onSelect(artifact)}
                className="bg-cd-surface-1/90 flex max-w-32 items-center gap-1 rounded-sm border border-line px-2 py-1 text-3xs tracking-wide uppercase hover:border-line-strong"
              >
                <FileText className="size-3 shrink-0" />
                <span className="truncate">{artifact.title}</span>
              </button>
              {hovered === artifact.id ? (
                <div className="z-command-bar bg-cd-surface-1 absolute top-full left-1/2 mt-1 w-44 -translate-x-1/2 rounded-sm border border-line p-2 text-3xs">
                  <p className="truncate text-ink">{artifact.title}</p>
                  <p className="text-ink-soft uppercase">
                    {artifact.kind} ·{" "}
                    {artifact.summary ? "Generated" : "JARVIS"}
                  </p>
                  <p className="text-ink-soft tabular-nums">
                    {relativeTime(artifact.createdAt)}
                  </p>
                </div>
              ) : null}
            </div>
          ))}
    </div>
  );
}

export const ArtifactsRing = memo(ArtifactsRingImpl);
