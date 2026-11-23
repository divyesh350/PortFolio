"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import type { ReactNode } from "react";

import { BootPreloader } from "@/components/motion/boot-preloader";
import { CustomCursor } from "@/components/motion/custom-cursor";
import { HorizontalPinTrack } from "@/components/motion/horizontal-pin-track";
import { ScrollProgressBar } from "@/components/motion/scroll-progress-bar";
import { SplitTextReveal } from "@/components/motion/split-text-reveal";
import { WordRevealText } from "@/components/motion/word-reveal-text";
import { SECTION_POSES, type SectionPoseId } from "@/components/three/pose-config";
import { getThreeBridge } from "@/components/three/three-bridge";
import { useSmoothScroll } from "@/components/motion/smooth-scroll-provider";
import { prefersReducedMotion } from "@/lib/reduced-motion";

gsap.registerPlugin(ScrollTrigger);

interface PortfolioMotionProps {
  children: ReactNode;
}

export function PortfolioMotion({ children }: PortfolioMotionProps) {
  const { scrollTo } = useSmoothScroll();

  useGSAP(() => {
    if (prefersReducedMotion()) {
      document.documentElement.classList.add("reduced-motion");
      return;
    }

    document.querySelectorAll("nav a, .brand").forEach((anchor) => {
      anchor.addEventListener("click", (event) => {
        const href = anchor.getAttribute("href");
        if (!href?.startsWith("#")) {
          return;
        }

        const target = document.querySelector(href);
        if (target) {
          event.preventDefault();
          scrollTo(target as HTMLElement);
        }
      });
    });

    gsap.to(".name", {
      yPercent: -22,
      ease: "none",
      scrollTrigger: {
        trigger: "#hero",
        start: "top top",
        end: "bottom top",
        scrub: true,
      },
    });

    gsap.to(".foot", {
      opacity: 0,
      ease: "none",
      scrollTrigger: {
        trigger: "#hero",
        start: "top top",
        end: "60% top",
        scrub: true,
      },
    });

    const name = document.querySelector(".name");
    if (name) {
      const nx = gsap.quickTo(name, "x", { duration: 1, ease: "power3" });
      const ny = gsap.quickTo(name, "y", { duration: 1, ease: "power3" });

      window.addEventListener("pointermove", (event) => {
        nx((event.clientX / window.innerWidth - 0.5) * -34);
        ny((event.clientY / window.innerHeight - 0.5) * -18);
      });
    }

    (Object.keys(SECTION_POSES) as SectionPoseId[]).forEach((sectionId) => {
      ScrollTrigger.create({
        trigger: `#${sectionId}`,
        start: "top 55%",
        end: "bottom 55%",
        onToggle(self) {
          if (self.isActive) {
            gsap.to(getThreeBridge().state, {
              ...SECTION_POSES[sectionId],
              duration: 1.4,
              ease: "power3.out",
              overwrite: true,
            });
          }
        },
      });
    });

    const hero = document.getElementById("hero");
    hero?.addEventListener("click", () => {
      const bridge = getThreeBridge();
      gsap.fromTo(
        bridge.state,
        { flash: 3 },
        { flash: 0, duration: 1.3, ease: "power3.out" },
      );
    });

    gsap.from(".groups div", {
      opacity: 0,
      y: 40,
      stagger: 0.12,
      duration: 0.9,
      ease: "power3.out",
      scrollTrigger: {
        trigger: ".groups",
        start: "top 85%",
      },
    });

    gsap.from("#contact h2", {
      yPercent: 30,
      opacity: 0,
      duration: 1.2,
      ease: "expo.out",
      scrollTrigger: {
        trigger: "#contact",
        start: "top 60%",
      },
    });
  }, [scrollTo]);

  return (
    <>
      <BootPreloader />
      <ScrollProgressBar />
      <CustomCursor />
      <SplitTextReveal selector=".name" />
      <WordRevealText id="say" />
      <HorizontalPinTrack />
      {children}
    </>
  );
}