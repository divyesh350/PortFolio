"use client";

import { usePersonalInfo } from "@/context/personal-info-context";
import { LiveClock } from "@/components/ui/live-clock";

export function HeroSection() {
  const { identity, hero } = usePersonalInfo();

  return (
    <section
      id="hero"
      className="relative flex min-h-155 h-svh flex-col justify-center px-(--gutter-x)"
    >
      <h1 className="name relative z-0 m-0 font-display text-(length:--text-hero) leading-[0.84] font-black uppercase tracking-[-0.01em]">
        <span className="block overflow-hidden pt-[0.04em] whitespace-nowrap">
          <i className="inline-block not-italic">{identity.firstName}</i>
        </span>
        <span className="block overflow-hidden pt-[0.04em] whitespace-nowrap">
          <i className="text-stroke-ink inline-block not-italic">{identity.lastName}</i>
        </span>
      </h1>
      <div className="foot absolute right-(--gutter-x) bottom-[calc(var(--safe-bottom)+32px)] left-(--gutter-x) z-(--z-hero-foot) flex items-end justify-between gap-6">
        <p className="m-0 max-w-[26em] text-[1.05rem] text-ink-soft">{hero.tagline}</p>
        <div className="meta text-right text-[0.92rem] leading-[1.9] text-mute">
          {hero.isAvailable ? (
            <>
              <span className="mr-2 inline-block h-1.75 w-1.75 rounded-full bg-[#9fe8ff] shadow-[0_0_12px_#9fe8ff]" />
              <b className="font-medium text-ink">{hero.availabilityLabel}</b>
              <br />
            </>
          ) : null}
          {hero.locationCity},{" "}
          <LiveClock timeZone={hero.timeZone} /> {hero.timeZoneAbbr}
          <br />
          {hero.interactiveHint}
        </div>
      </div>
    </section>
  );
}