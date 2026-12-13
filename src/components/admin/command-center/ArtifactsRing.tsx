"use client";

import type { ArtifactCard } from "./types";

interface ArtifactsRingProps {
  artifacts: ArtifactCard[];
  filter: string;
  typeFilter: string;
  onSelect: (artifact: ArtifactCard) => void;
}

const TYPE_OPTIONS = ["All", "HTML", "Report", "Prep Kit", "Dossier", "Vault"];

export function ArtifactsRing({
  artifacts,
  filter,
  typeFilter,
  onSelect,
}: ArtifactsRingProps) {
  const q = filter.trim().toLowerCase();
  const filtered = artifacts.filter((a) => {
    if (q && !a.title.toLowerCase().includes(q)) return false;
    if (typeFilter === "All") return true;
    const map: Record<string, string[]> = {
      HTML: ["html", "micro_app"],
      Report: ["report", "markdown"],
      "Prep Kit": ["prep_kit"],
      Dossier: ["dossier"],
      Vault: ["pdf", "image"],
    };
    return map[typeFilter]?.includes(a.kind) ?? true;
  });

  const ring = filtered.slice(0, 12);

  return (
    <div className="flex w-full flex-col gap-3">
      <div className="relative mx-auto aspect-square w-full max-w-md">
        {ring.length === 0 ? (
          <p className="absolute inset-0 flex items-center justify-center text-sm text-ink-soft">
            No artifacts yet
          </p>
        ) : (
          ring.map((artifact, index) => {
            const angle = (2 * Math.PI * index) / ring.length;
            const radius = 42;
            const x = 50 + radius * Math.cos(angle - Math.PI / 2);
            const y = 50 + radius * Math.sin(angle - Math.PI / 2);
            return (
              <button
                key={artifact.id}
                type="button"
                className="absolute w-24 -translate-1/2 rounded-sm border border-line bg-surface p-2 text-left text-xs text-ink transition hover:border-line-strong"
                style={{ left: `${x}%`, top: `${y}%` }}
                onClick={() => onSelect(artifact)}
              >
                <span className="line-clamp-2 font-medium">
                  {artifact.title}
                </span>
                <span className="mt-1 block tracking-wide text-ink-soft uppercase">
                  {artifact.kind}
                </span>
              </button>
            );
          })
        )}
      </div>
      {filtered.length > 12 ? (
        <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
          {filtered.slice(12, 24).map((a) => (
            <button
              key={a.id}
              type="button"
              className="rounded-sm border border-line p-2 text-left text-xs"
              onClick={() => onSelect(a)}
            >
              {a.title}
            </button>
          ))}
        </div>
      ) : null}
      <div className="sr-only">{TYPE_OPTIONS.join(", ")}</div>
    </div>
  );
}
