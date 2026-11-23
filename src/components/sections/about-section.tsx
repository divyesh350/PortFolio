"use client";

import { usePersonalInfo } from "@/context/personal-info-context";

export function AboutSection() {
  const { about } = usePersonalInfo();

  return (
    <section id="about" className="px-[var(--gutter-x)] py-[16vh]">
      <p
        id="say"
        className="say m-0 mb-[8vh] max-w-[17em] font-display text-[length:var(--text-say)] leading-[1.04] font-bold uppercase"
      >
        {about.statement}
      </p>
      <div className="two grid max-w-[880px] grid-cols-1 gap-[6vw] md:grid-cols-2">
        {about.paragraphs.map((paragraph) => (
          <p key={paragraph} className="m-0 text-ink-body">
            {paragraph}
          </p>
        ))}
      </div>
    </section>
  );
}