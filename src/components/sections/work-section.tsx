"use client";

import { useRef } from "react";

import { HorizontalPinTrack } from "@/components/motion/horizontal-pin-track";
import { usePersonalInfo } from "@/context/personal-info-context";
import { TiltCard } from "@/components/ui/tilt-card";
import { SectionHeading } from "@/components/ui/section-heading";
import type { ProjectRecord } from "@/types/portfolio";

interface WorkSectionProps {
  projects: ProjectRecord[];
}

export function WorkSection({ projects }: WorkSectionProps) {
  const { sections } = usePersonalInfo();
  const pinRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);

  return (
    <section id="work" aria-label="Selected work" className="relative">
      <HorizontalPinTrack
        trackRef={trackRef}
        pinRef={pinRef}
        projectCount={projects.length}
      />
      <div
        ref={pinRef}
        className="pin flex h-svh flex-col justify-center gap-[5vh] overflow-hidden px-(--gutter-x)"
      >
        <SectionHeading>{sections.workHeading}</SectionHeading>
        <div
          ref={trackRef}
          className="work-track track flex gap-7 will-change-transform"
        >
          {projects.map((project) => (
            <TiltCard
              key={project.id}
              className="panel flex h-[min(56vh,470px)] shrink-0 basis-[min(540px,82vw)] flex-col justify-between border border-line bg-(--color-surface-card) p-[34px] transition-[border-color,background] duration-300 hover:border-red hover:bg-(--color-surface-card-hover)"
            >
              <div>
                <h3 className="m-0 mb-3.5 font-display text-(length:--text-panel-title) leading-[0.95] font-black uppercase">
                  {project.title}
                </h3>
                <p className="m-0 text-[0.98rem] text-ink-body">{project.summary}</p>
              </div>
              <small className="text-[0.88rem] tracking-[0.02em] text-gold">
                {project.techStack.join(", ")}
              </small>
            </TiltCard>
          ))}
        </div>
      </div>
    </section>
  );
}