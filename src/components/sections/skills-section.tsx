"use client";

import { useRef } from "react";

import { SkillsMarqueeScroll } from "@/components/motion/skills-marquee-scroll";
import { VelocityMarqueeRow } from "@/components/motion/velocity-marquee-row";
import { SectionHeading } from "@/components/ui/section-heading";
import { usePersonalInfo } from "@/context/personal-info-context";
import type {
  SkillGroupRecord,
  SkillMarqueeRowRecord,
} from "@/types/portfolio";

interface SkillsSectionProps {
  skillGroups: SkillGroupRecord[];
  marqueeRows: SkillMarqueeRowRecord[];
}

export function SkillsSection({
  skillGroups,
  marqueeRows,
}: SkillsSectionProps) {
  const { sections } = usePersonalInfo();
  const sectionRef = useRef<HTMLElement>(null);

  return (
    <section
      id="skills"
      ref={sectionRef}
      className="section-skills overflow-hidden"
    >
      <SkillsMarqueeScroll
        sectionRef={sectionRef}
        rowCount={marqueeRows.length}
      />
      <SectionHeading className="px-gutter section-heading-pad">
        {sections.skillsHeading}
      </SectionHeading>
      <div className="skills-marquee space-y-2">
        {marqueeRows.map((row) => (
          <VelocityMarqueeRow
            key={row.id}
            items={row.items}
            direction={row.direction}
            shiftPercent={
              row.direction === "left" ? -row.shiftPercent : row.shiftPercent
            }
          />
        ))}
      </div>
      <div className="groups mt-groups grid grid-cols-1 gap-6 px-gutter sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(220px,1fr))] md:gap-8">
        {skillGroups.map((group) => (
          <div
            key={group.id}
            className="skill-group-card border-t border-line pt-4.5"
          >
            <h3 className="m-0 mb-2.5 font-display text-2xl font-bold tracking-group text-gold uppercase">
              {group.title}
            </h3>
            <p className="m-0 text-ui-body text-ink-body">
              {group.items.join(", ")}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}
