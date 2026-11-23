"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";

interface SplitTextRevealProps {
  selector: string;
}

export function SplitTextReveal({ selector }: SplitTextRevealProps) {
  useGSAP(() => {
    const words = document.querySelectorAll(`${selector} i`);

    words.forEach((word) => {
      const element = word as HTMLElement;
      element.innerHTML = element.textContent
        ?.split("")
        .map((char) => `<span class="ch">${char}</span>`)
        .join("") ?? "";
    });

    gsap.from(`${selector} .ch`, {
      yPercent: 115,
      rotate: 7,
      duration: 1.1,
      ease: "expo.out",
      stagger: 0.035,
      delay: 1.35,
    });
  }, [selector]);

  return null;
}