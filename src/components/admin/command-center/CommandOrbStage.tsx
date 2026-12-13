"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { ArtifactsRing } from "./ArtifactsRing";
import type { OrbJob } from "@/hooks/use-job-orb-stream";
import { OrbJobNodes } from "./OrbJobNodes";
import type { ArtifactCard } from "./types";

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

interface CommandOrbStageProps {
  artifacts: ArtifactCard[];
  artifactFilter: string;
  artifactTypeFilter: string;
  onSelectArtifact: (a: ArtifactCard) => void;
  orbJobs?: OrbJob[];
  globeVisualState?: "idle" | "listening" | "thinking" | "speaking" | "alert";
}

export function CommandOrbStage({
  artifacts,
  artifactFilter,
  artifactTypeFilter,
  onSelectArtifact,
  orbJobs = [],
  globeVisualState = "idle",
}: CommandOrbStageProps) {
  return (
    <div className="flex h-full flex-col items-center gap-4">
      <div className="relative aspect-square w-full max-w-sm">
        <OrbJobNodes jobs={orbJobs} />
        <div
          className="absolute inset-4 rounded-full border border-line"
          data-globe-state={globeVisualState}
        />
        <Link
          href="/admin/brain"
          className="absolute inset-8 block overflow-hidden rounded-full"
        >
          <ParticleGlobe className="size-full opacity-90" />
        </Link>
        <OrbQuickActions />
      </div>
      <ArtifactsRing
        artifacts={artifacts}
        filter={artifactFilter}
        typeFilter={artifactTypeFilter}
        onSelect={onSelectArtifact}
      />
    </div>
  );
}

function OrbQuickActions() {
  return (
    <div className="absolute -bottom-2 left-1/2 flex -translate-x-1/2 gap-2 text-3xs tracking-wide uppercase">
      <Link
        href="/admin/brain"
        className="rounded-sm border border-line px-2 py-1"
      >
        Brain
      </Link>
      <Link
        href="/admin/chat"
        className="rounded-sm border border-line px-2 py-1"
      >
        Voice
      </Link>
      <Link
        href="/admin/chat"
        className="rounded-sm border border-line px-2 py-1"
      >
        Prompt
      </Link>
    </div>
  );
}
