"use client";

import { JarvisMarkdown } from "@/components/jarvis/shared/jarvis-markdown";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import Link from "next/link";
import { useEffect, useRef } from "react";

gsap.registerPlugin(useGSAP);

export function SkillDocumentOverlay({
  title,
  text,
  running,
  canSpeak,
  onSpeak,
  onStopSpeak,
  onClose,
}: {
  title: string;
  text: string;
  running: boolean;
  canSpeak: boolean;
  onSpeak: () => void;
  onStopSpeak: () => void;
  onClose: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const closeAnimatedRef = useRef(onClose);

  useGSAP(
    (_context, contextSafe) => {
      const root = rootRef.current;
      if (!root) return;
      const scrim = root.querySelector<HTMLElement>("[data-skill-scrim]");
      const sheet = root.querySelector<HTMLElement>("[data-skill-sheet]");
      if (!scrim || !sheet) return;
      const mm = gsap.matchMedia();
      mm.add(
        {
          reduceMotion: "(prefers-reduced-motion: reduce)",
          motionOk: "(prefers-reduced-motion: no-preference)",
        },
        (media) => {
          const reduce = Boolean(media.conditions?.reduceMotion);
          gsap.fromTo(
            scrim,
            { autoAlpha: 0 },
            { autoAlpha: 1, duration: reduce ? 0 : 0.32, ease: "power3.out" },
          );
          gsap.fromTo(
            sheet,
            { autoAlpha: 0, y: reduce ? 0 : 16 },
            {
              autoAlpha: 1,
              y: 0,
              duration: reduce ? 0 : 0.32,
              ease: "power3.out",
            },
          );
        },
      );
      const safeClose = contextSafe ?? ((fn: () => void) => fn);
      closeAnimatedRef.current = safeClose(() => {
        const reduce = window.matchMedia(
          "(prefers-reduced-motion: reduce)",
        ).matches;
        gsap.to(sheet, {
          autoAlpha: 0,
          y: reduce ? 0 : 12,
          duration: reduce ? 0 : 0.22,
          ease: "power2.in",
        });
        gsap.to(scrim, {
          autoAlpha: 0,
          duration: reduce ? 0 : 0.22,
          ease: "power2.in",
          onComplete: onClose,
        });
      });
      return () => mm.revert();
    },
    { scope: rootRef, dependencies: [onClose] },
  );

  const closeAnimated = () => {
    closeAnimatedRef.current();
  };

  useEffect(() => {
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeAnimatedRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div
      ref={rootRef}
      className="ja-skill-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ja-skill-title"
    >
      <button
        type="button"
        data-skill-scrim
        className="ja-skill-scrim"
        aria-label="Close skill document"
        onClick={closeAnimated}
      />
      <article data-skill-sheet className="ja-skill-sheet">
        <header className="ja-skill-sheet-head">
          <h2 id="ja-skill-title">{title}</h2>
          <button
            ref={closeRef}
            type="button"
            onClick={closeAnimated}
            className="ja-skill-close"
          >
            Close
          </button>
        </header>
        <div className="ja-skill-sheet-body">
          <div role="status" className="wrap-anywhere">
            <JarvisMarkdown content={text.replace(/<br\s*\/?>/gi, "\n")} />
          </div>
          {!running && (
            <div className="ja-skill-sheet-actions">
              <button type="button" disabled={!canSpeak} onClick={onSpeak}>
                Play excerpt
              </button>
              <button type="button" onClick={onStopSpeak}>
                Stop audio
              </button>
              <Link href="/artifacts">Open artifacts</Link>
            </div>
          )}
        </div>
      </article>
    </div>
  );
}
