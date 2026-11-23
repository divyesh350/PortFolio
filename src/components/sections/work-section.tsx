"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { HorizontalPinTrack } from "@/components/motion/horizontal-pin-track";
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

  const syncActiveIndex = useCallback(() => {
    const track = trackRef.current;
    if (!track || window.innerWidth >= 768) {
      return;
    }

    const cards = track.querySelectorAll<HTMLElement>(".panel");
    if (!cards.length) {
      return;
    }

    const trackRect = track.getBoundingClientRect();
    const trackCenter = trackRect.left + trackRect.width / 2;
    let closest = 0;
    let closestDistance = Number.POSITIVE_INFINITY;

    cards.forEach((card, index) => {
      const rect = card.getBoundingClientRect();
      const cardCenter = rect.left + rect.width / 2;
      const distance = Math.abs(cardCenter - trackCenter);
      if (distance < closestDistance) {
        closestDistance = distance;
        closest = index;
      }
    });

    setActiveIndex(closest);
  }, []);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) {
      return;
    }

    const onScroll = () => {
      syncActiveIndex();
    };

    track.addEventListener("scroll", onScroll, { passive: true });
    syncActiveIndex();

    return () => {
      track.removeEventListener("scroll", onScroll);
    };
  }, [projects.length, syncActiveIndex]);

  function scrollToCard(index: number) {
    const track = trackRef.current;
    if (!track) {
      return;
    }

    const card = track.querySelectorAll<HTMLElement>(".panel")[index];
    card?.scrollIntoView({
      behavior: "smooth",
      inline: "center",
      block: "nearest",
    });
    setActiveIndex(index);
  }

  return (
    <section id="work" aria-label="Selected work" className="relative">
      <HorizontalPinTrack
        trackRef={trackRef}
        pinRef={pinRef}
        projectCount={projects.length}
      />
      <div
        ref={pinRef}
        className="pin flex flex-col justify-center gap-[5vh] overflow-hidden px-(--gutter-x) py-20 md:h-svh md:py-0"
      >
        <SectionHeading>{sections.workHeading}</SectionHeading>
        <p className="m-0 text-ui-foot text-mute md:hidden">Swipe to explore</p>
        <div
          ref={trackRef}
          className="work-track track flex gap-4 overflow-x-auto snap-x snap-mandatory scroll-px-(--gutter-x) pb-2 -mx-(--gutter-x) px-(--gutter-x) no-scrollbar will-change-transform md:mx-0 md:gap-7 md:overflow-visible md:snap-none md:px-0 md:pb-0"
        >
          {projects.map((project) => (
            <TiltCard
              key={project.id}
              className="panel flex h-auto min-h-[280px] w-[84vw] max-w-[360px] shrink-0 snap-start flex-col justify-between border border-line bg-surface-card p-6 transition-[border-color,background] duration-300 hover:border-red hover:bg-(--color-surface-card-hover) md:h-[min(56vh,470px)] md:w-auto md:max-w-none md:basis-[min(540px,82vw)] md:p-8.5"
            >
              <div>
                <h3 className="m-0 mb-3.5 font-display text-(length:--text-panel-title) leading-display-tight font-black uppercase">
                  {project.title}
                </h3>
                <p className="m-0 text-ui-body text-ink-body">{project.summary}</p>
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
                "h-2 w-2 rounded-full border border-line transition-colors",
                activeIndex === index ? "border-red bg-red" : "bg-transparent",
              )}
            />
          ))}
        </div>
      </div>
    </section>
  );
}