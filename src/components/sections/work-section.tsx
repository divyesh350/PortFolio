"use client";

import { usePersonalInfo } from "@/context/personal-info-context";
import { TiltCard } from "@/components/ui/tilt-card";
import { SectionHeading } from "@/components/ui/section-heading";
import type { ProjectRecord } from "@/types/portfolio";

interface WorkSectionProps {
  projects: ProjectRecord[];
}

export function WorkSection({ projects }: WorkSectionProps) {
  const { sections } = usePersonalInfo();

  return (
    <section id="work" aria-label="Selected work" className="relative">
      <div className="pin flex h-[100svh] flex-col justify-center gap-[5vh] overflow-hidden px-[var(--gutter-x)]">
        <SectionHeading>{sections.workHeading}</SectionHeading>
        <div className="track flex gap-7 will-change-transform">
          {projects.map((project) => (
            <TiltCard
              key={project.id}
              className="panel flex h-[min(56vh,470px)] w-[min(540px,82vw)] shrink-0 flex-col justify-between border border-line bg-[var(--color-surface-card)] p-[34px] transition-[border-color,background] duration-300 hover:border-red hover:bg-[var(--color-surface-card-hover)]"
            >
              <div>
                <h3 className="m-0 mb-3.5 font-display text-[length:var(--text-panel-title)] leading-[0.95] font-black uppercase">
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