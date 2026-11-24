"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

import { useGsapReady } from "@/hooks/use-gsap-ready";

gsap.registerPlugin(ScrollTrigger);

interface WordRevealTextProps {
  id: string;
}

export function WordRevealText({ id }: WordRevealTextProps) {
  const gsapReady = useGsapReady();

  useGSAP(() => {
    if (!gsapReady) {
      return;
    }

    const root = document.getElementById(id);
    const spans = root?.querySelectorAll(".say-word");
    if (!root || !spans?.length) {
      return;
    }

    gsap.to(spans, {
      opacity: 1,
      stagger: 0.12,
      ease: "none",
      immediateRender: false,
      scrollTrigger: {
        trigger: root,
        start: "top 80%",
        end: "bottom 45%",
        scrub: true,
        invalidateOnRefresh: true,
      },
    });
  }, [id, gsapReady]);

  return null;
}
