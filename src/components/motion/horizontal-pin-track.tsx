"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

gsap.registerPlugin(ScrollTrigger);

export function HorizontalPinTrack() {
  useGSAP(() => {
    const track = document.querySelector(".track") as HTMLElement | null;

    if (!track) {
      return;
    }

    const getDistance = () =>
      Math.max(0, track.scrollWidth - window.innerWidth + window.innerWidth * 0.08);

    gsap.to(track, {
      x: () => -getDistance(),
      ease: "none",
      scrollTrigger: {
        trigger: "#work",
        start: "top top",
        end: () => `+=${getDistance()}`,
        pin: ".pin",
        scrub: 1,
        invalidateOnRefresh: true,
      },
    });
  }, []);

  return null;
}