"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useRef } from "react";

gsap.registerPlugin(ScrollTrigger);

export function ScrollProgressBar() {
  const ref = useRef<HTMLDivElement | null>(null);

  useGSAP(() => {
    const bar = ref.current;
    if (!bar) {
      return;
    }

    gsap.to(bar, {
      scaleX: 1,
      ease: "none",
      scrollTrigger: {
        start: 0,
        end: "max",
        scrub: true,
      },
    });
  }, []);

  return (
    <div
      ref={ref}
      id="bar"
      className="fixed top-(--safe-top) left-0 z-(--z-progress) h-0.5 w-full origin-left scale-x-0 bg-red"
    />
  );
}
