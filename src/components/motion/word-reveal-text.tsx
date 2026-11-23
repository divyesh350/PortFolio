"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

gsap.registerPlugin(ScrollTrigger);

interface WordRevealTextProps {
  id: string;
}

export function WordRevealText({ id }: WordRevealTextProps) {
  useGSAP(() => {
    const element = document.getElementById(id);
    if (!element) {
      return;
    }

    element.innerHTML =
      element.textContent
        ?.split(" ")
        .map((word) => `<span class="opacity-[0.14]">${word}</span>`)
        .join(" ") ?? "";

    gsap.to(`#${id} span`, {
      opacity: 1,
      stagger: 0.12,
      ease: "none",
      scrollTrigger: {
        trigger: `#${id}`,
        start: "top 80%",
        end: "bottom 45%",
        scrub: true,
      },
    });
  }, [id]);

  return null;
}