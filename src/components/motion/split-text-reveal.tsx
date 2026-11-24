"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";

import { useGsapReady } from "@/hooks/use-gsap-ready";

interface SplitTextRevealProps {
  selector: string;
}

export function SplitTextReveal({ selector }: SplitTextRevealProps) {
  const gsapReady = useGsapReady();

  useGSAP(() => {
    if (!gsapReady) {
      return;
    }

    const chars = document.querySelectorAll(`${selector} .ch`);
    if (!chars.length) {
      return;
    }

    gsap.from(chars, {
      yPercent: 115,
      rotate: 7,
      duration: 1.1,
      ease: "expo.out",
      stagger: 0.035,
      delay: 1.35,
      immediateRender: false,
    });
  }, [selector, gsapReady]);

  return null;
}
