"use client";

import { LiveClock } from "@/components/ui/live-clock";
import { cn } from "@/lib/cn";
import { usePersonalInfo } from "@/context/personal-info-context";

function SplitNameLine({ text, stroke }: { text: string; stroke?: boolean }) {
  return (
    <i className={cn("inline-block not-italic", stroke && "text-stroke-ink")}>
      {text.split("").map((char, index) => (
        <span key={`${char}-${index}`} className="ch">
          {char}
        </span>
      ))}
    </i>
  );
}

export function HeroSection({ hasResume = false }: { hasResume?: boolean }) {
  const { identity, hero } = usePersonalInfo();

  return (
    <section
      id="hero"
      className="relative flex min-h-svh flex-col justify-between px-(--gutter-x) pt-[calc(var(--safe-top)+88px)] pb-[calc(var(--safe-bottom)+24px)] md:h-svh md:min-h-155 md:justify-center md:py-0"
    >
      <h1 className="name relative z-0 m-0 font-display text-(length:--text-hero) leading-hero font-black uppercase tracking-hero">
        <span className="block overflow-hidden pt-[0.04em] whitespace-nowrap">
          <SplitNameLine text={identity.firstName} />
        </span>
        <span className="block overflow-hidden pt-[0.04em] whitespace-nowrap">
          <SplitNameLine text={identity.lastName} stroke />
        </span>
      </h1>
      <div className="foot static z-(--z-hero-foot) mt-8 flex flex-col items-start gap-4 md:absolute md:right-(--gutter-x) md:bottom-[calc(var(--safe-bottom)+32px)] md:left-(--gutter-x) md:mt-0 md:flex-row md:items-end md:justify-between">
        <div className="flex flex-col items-start gap-3">
          <p className="m-0 max-w-tagline text-ui-tagline text-ink-soft">
            {hero.tagline}
          </p>
          {hasResume ? (
            <a
              href="/api/resume"
              download="Divyesh-Bakaraniya-Resume.pdf"
              className="group inline-flex min-h-9 items-center gap-2 border border-line bg-bg/75 px-3.5 py-1.5 font-sans text-[11px] font-semibold uppercase tracking-[0.14em] text-ink no-underline backdrop-blur-xs transition-colors hover:border-red hover:text-red"
            >
              <span>Download Resume</span>
              <span
                aria-hidden="true"
                className="text-red transition-transform group-hover:translate-y-0.5"
              >
                ↓
              </span>
            </a>
          ) : null}
        </div>
        <div className="meta text-left text-ui-nav leading-meta text-mute md:text-right">
          {hero.isAvailable ? (
            <>
              <span className="status-dot mr-2 inline-block h-1.75 w-1.75 rounded-full" />
              <b className="font-medium text-ink">{hero.availabilityLabel}</b>
              <br />
            </>
          ) : null}
          {hero.locationCity}, <LiveClock timeZone={hero.timeZone} />{" "}
          {hero.timeZoneAbbr}
          <br />
          {hero.interactiveHint}
        </div>
      </div>
    </section>
  );
}
