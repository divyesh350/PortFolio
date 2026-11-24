"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useRef, useState } from "react";

import { SectionHeading } from "@/components/ui/section-heading";
import { usePersonalInfo } from "@/context/personal-info-context";
import { useGsapReady } from "@/hooks/use-gsap-ready";
import { cn } from "@/lib/cn";
import { prefersReducedMotion } from "@/lib/reduced-motion";
import type { ExperienceRecord } from "@/types/portfolio";

gsap.registerPlugin(ScrollTrigger);

const MOBILE_HIGHLIGHT_PREVIEW = 3;

interface ExperienceSectionProps {
  experiences: ExperienceRecord[];
}

function formatIndex(index: number) {
  return String(index + 1).padStart(2, "0");
}

interface ExperienceCardProps {
  entry: ExperienceRecord;
  index: number;
}

function ExperienceCard({ entry, index }: ExperienceCardProps) {
  const [expanded, setExpanded] = useState(false);
  const hasManyHighlights = entry.highlights.length > MOBILE_HIGHLIGHT_PREVIEW;
  const visibleHighlights =
    hasManyHighlights && !expanded
      ? entry.highlights.slice(0, MOBILE_HIGHLIGHT_PREVIEW)
      : entry.highlights;
  const hiddenCount = entry.highlights.length - MOBILE_HIGHLIGHT_PREVIEW;

  return (
    <article
      className="experience-card group relative grid gap-6 border border-line bg-surface-card p-6 transition-[border-color,background] duration-300 hover:border-red hover:bg-(--color-surface-card-hover) md:grid-cols-[260px_1fr] md:gap-10 md:p-8 lg:grid-cols-[300px_1fr]"
      data-current={entry.isCurrent ? "true" : "false"}
    >
      <div className="relative pl-6 md:sticky md:top-[calc(var(--safe-top)+96px)] md:self-start md:pl-0">
        <span
          className="experience-node absolute top-2 left-0 z-1 h-2.5 w-2.5 -translate-x-1/2 rounded-full md:top-3 md:-left-5 md:translate-x-0"
          aria-hidden
        />
        <div className="font-display text-3xl font-black text-stroke-muted md:text-4xl">
          {formatIndex(index)}
        </div>
        <p className="mt-2 text-ui-body text-mute">{entry.period}</p>
        <p className="mt-1 text-ui-foot text-ink-soft">{entry.location}</p>
        {entry.employmentType ? (
          <span className="mt-3 inline-block border border-line px-2 py-0.5 text-ui-foot tracking-tech text-gold uppercase">
            {entry.employmentType}
          </span>
        ) : null}
        {entry.isCurrent ? (
          <span className="mt-3 flex items-center gap-2 text-ui-foot text-arc">
            <span className="status-dot h-2 w-2 shrink-0 rounded-full" />
            Present
          </span>
        ) : null}
      </div>

      <div className="min-w-0">
        <h3 className="m-0 font-display text-(length:--text-panel-title) leading-display-tight font-black uppercase">
          {entry.role}
        </h3>
        {entry.companyUrl ? (
          <a
            href={entry.companyUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-block font-display text-xl font-bold text-gold no-underline transition-colors hover:text-red"
          >
            {entry.company}
          </a>
        ) : (
          <p className="mt-2 m-0 font-display text-xl font-bold text-gold">
            {entry.company}
          </p>
        )}
        {entry.summary ? (
          <p className="mt-4 m-0 text-ui-body text-ink-body">{entry.summary}</p>
        ) : null}
        <ul className="mt-5 space-y-3 pl-0 list-none">
          {visibleHighlights.map((highlight) => (
            <li
              key={highlight}
              className="relative pl-4 text-ui-body text-ink-body before:absolute before:left-0 before:text-red before:content-['–']"
            >
              {highlight}
            </li>
          ))}
        </ul>
        {hasManyHighlights ? (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            className={cn(
              "mt-4 min-h-10 text-ui-nav text-mute underline-offset-4 transition-colors hover:text-ink md:hidden",
              expanded && "hidden",
            )}
          >
            Show {hiddenCount} more highlight{hiddenCount === 1 ? "" : "s"}
          </button>
        ) : null}
        {hasManyHighlights && expanded ? (
          <button
            type="button"
            onClick={() => setExpanded(false)}
            className="mt-4 min-h-10 text-ui-nav text-mute underline-offset-4 transition-colors hover:text-ink md:hidden"
          >
            Show less
          </button>
        ) : null}
        {entry.techStack.length > 0 ? (
          <small className="mt-6 block text-ui-foot tracking-tech text-gold">
            {entry.techStack.join(", ")}
          </small>
        ) : null}
      </div>
    </article>
  );
}

export function ExperienceSection({ experiences }: ExperienceSectionProps) {
  const { sections } = usePersonalInfo();
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const progressRef = useRef<HTMLDivElement | null>(null);
  const gsapReady = useGsapReady();

  useGSAP(() => {
    if (!gsapReady) {
      return;
    }

    const timeline = timelineRef.current;
    const progress = progressRef.current;

    if (!timeline || !progress) {
      return;
    }

    const cards = timeline.querySelectorAll<HTMLElement>(".experience-card");

    if (prefersReducedMotion()) {
      progress.style.height = "100%";
      cards.forEach((card) => card.classList.add("is-reached"));
      return;
    }

    const trigger = ScrollTrigger.create({
      trigger: timeline,
      start: "top 72%",
      end: "bottom 38%",
      scrub: 0.45,
      invalidateOnRefresh: true,
      onUpdate(self) {
        progress.style.height = `${self.progress * 100}%`;

        cards.forEach((card, index) => {
          const threshold =
            cards.length <= 1 ? 0 : index / Math.max(cards.length - 1, 1);
          card.classList.toggle(
            "is-reached",
            self.progress + 0.02 >= threshold,
          );
        });
      },
    });

    const refresh = () => ScrollTrigger.refresh();
    const frame = requestAnimationFrame(refresh);

    return () => {
      cancelAnimationFrame(frame);
      trigger.kill();
      progress.style.height = "0%";
      cards.forEach((card) => card.classList.remove("is-reached"));
    };
  }, [gsapReady, experiences.length]);

  if (experiences.length === 0) {
    return null;
  }

  return (
    <section
      id="experience"
      aria-label="Professional experience"
      className="experience-section relative px-(--gutter-x) py-20 md:py-[14vh]"
    >
      <SectionHeading className="mb-10 md:mb-14">
        {sections.experienceHeading}
      </SectionHeading>

      <div
        ref={timelineRef}
        className="experience-timeline relative space-y-8 md:space-y-10"
      >
        <div
          className="experience-spine pointer-events-none absolute top-3 bottom-3 left-0 w-0.5 bg-line md:-left-3"
          aria-hidden
        >
          <div
            ref={progressRef}
            className="experience-spine-progress relative w-full bg-red"
            style={{ height: "0%" }}
          >
            <span className="experience-spine-head absolute bottom-0 left-1/2 h-2.5 w-2.5 -translate-x-1/2 translate-y-1/2 rounded-full bg-red" />
          </div>
        </div>

        {experiences.map((entry, index) => (
          <ExperienceCard key={entry.id} entry={entry} index={index} />
        ))}
      </div>
    </section>
  );
}
