"use client";

import { usePersonalInfo } from "@/context/personal-info-context";

export function AboutSection() {
  const { about } = usePersonalInfo();
  const words = about.statement.split(" ");

  return (
    <section id="about" className="px-(--gutter-x) py-20 md:py-[16vh]">
      <p
        id="say"
        className="say m-0 mb-say max-w-say font-display text-(length:--text-say) leading-say font-bold uppercase"
      >
        {words.map((word, index) => (
          <span key={`${word}-${index}`}>
            <span className="say-word">{word}</span>
            {index < words.length - 1 ? " " : null}
          </span>
        ))}
      </p>
      <div className="two grid max-w-220 grid-cols-1 gap-6 md:grid-cols-2 md:gap-[6vw]">
        {about.paragraphs.map((paragraph) => (
          <p key={paragraph} className="m-0 text-ink-body">
            {paragraph}
          </p>
        ))}
      </div>
    </section>
  );
}
