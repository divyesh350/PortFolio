"use client";

import { usePersonalInfo } from "@/context/personal-info-context";

export function AboutSection() {
  const { about } = usePersonalInfo();
  const words = about.statement.split(" ");

  return (
    <section id="about" className="px-(--gutter-x) py-[16vh]">
      <p
        id="say"
        className="say m-0 mb-[8vh] max-w-[17em] font-display text-(length:--text-say) leading-[1.04] font-bold uppercase"
      >
        {words.map((word, index) => (
          <span key={`${word}-${index}`}>
            <span className="say-word">{word}</span>
            {index < words.length - 1 ? " " : null}
          </span>
        ))}
      </p>
      <div className="two grid max-w-220 grid-cols-1 gap-[6vw] md:grid-cols-2">
        {about.paragraphs.map((paragraph) => (
          <p key={paragraph} className="m-0 text-ink-body">
            {paragraph}
          </p>
        ))}
      </div>
    </section>
  );
}