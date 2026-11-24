"use client";

import { useCallback, useRef, useState } from "react";

import {
  HorizontalPinTrack,
  scrollWorkToIndex,
} from "@/components/motion/horizontal-pin-track";
import { usePersonalInfo } from "@/context/personal-info-context";
import { TiltCard } from "@/components/ui/tilt-card";
import { SectionHeading } from "@/components/ui/section-heading";
import { cn } from "@/lib/cn";
import type { ProjectRecord } from "@/types/portfolio";

interface WorkSectionProps {
  projects: ProjectRecord[];
}

export function WorkSection({ projects }: WorkSectionProps) {
  const { sections } = usePersonalInfo();
  const pinRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const onActiveIndexChange = useCallback((index: number) => {
    setActiveIndex(index);
  }, []);

  function scrollToCard(index: number) {
    scrollWorkToIndex(index, projects.length);
    setActiveIndex(index);
  }

  return (
    <section id="work" aria-label="Selected work" className="relative">
      <HorizontalPinTrack
        trackRef={trackRef}
        pinRef={pinRef}
        projectCount={projects.length}
        onActiveIndexChange={onActiveIndexChange}
      />
      <div
        ref={pinRef}
        className="pin flex h-svh min-h-svh flex-col justify-center gap-[4vh] overflow-hidden px-(--gutter-x)"
      >
        <SectionHeading>{sections.workHeading}</SectionHeading>
        <p className="m-0 text-ui-foot text-mute md:hidden">
          Scroll to explore projects
        </p>
        <div
          ref={trackRef}
          className="work-track track flex gap-4 will-change-transform md:gap-7"
        >
          {projects.map((project) => (
            <TiltCard
              key={project.id}
              className="panel flex h-[min(52vh,420px)] shrink-0 basis-[min(540px,84vw)] flex-col justify-between border border-line bg-surface-card p-6 transition-[border-color,background] duration-300 hover:border-red hover:bg-(--color-surface-card-hover) md:h-[min(56vh,470px)] md:basis-[min(540px,82vw)] md:p-8.5"
            >
              <div>
                <h3 className="m-0 mb-3.5 font-display text-(length:--text-panel-title) leading-display-tight font-black uppercase">
                  {project.title}
                </h3>
                <p className="m-0 text-ui-body text-ink-body">
                  {project.summary}
                </p>
              </div>
              <small className="text-ui-foot tracking-tech text-gold">
                {project.techStack.join(", ")}
              </small>
            </TiltCard>
          ))}
        </div>
        <div
          className="flex items-center justify-center gap-2 md:hidden"
          role="tablist"
          aria-label="Project slides"
        >
          {projects.map((project, index) => (
            <button
              key={project.id}
              type="button"
              role="tab"
              aria-selected={activeIndex === index}
              aria-label={`Go to ${project.title}`}
              onClick={() => scrollToCard(index)}
              className={cn(
                "h-2.5 w-2.5 rounded-full border border-line transition-colors",
                activeIndex === index ? "border-red bg-red" : "bg-transparent",
              )}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
