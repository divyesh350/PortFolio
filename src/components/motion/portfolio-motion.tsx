"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import type { ReactNode } from "react";

import { BootPreloader } from "@/components/motion/boot-preloader";
import { CustomCursor } from "@/components/motion/custom-cursor";
import { ScrollProgressBar } from "@/components/motion/scroll-progress-bar";
import { SplitTextReveal } from "@/components/motion/split-text-reveal";
import { WordRevealText } from "@/components/motion/word-reveal-text";
import {
  MOBILE_SECTION_POSES,
  SECTION_POSES,
  type SectionPoseId,
} from "@/components/three/pose-config";
import { getThreeBridge } from "@/components/three/three-bridge";
import { useSmoothScroll } from "@/components/motion/smooth-scroll-provider";
import { useGsapReady } from "@/hooks/use-gsap-ready";
import { prefersReducedMotion } from "@/lib/reduced-motion";

gsap.registerPlugin(ScrollTrigger);

interface PortfolioMotionProps {
  children: ReactNode;
}

export function PortfolioMotion({ children }: PortfolioMotionProps) {
  const { scrollTo } = useSmoothScroll();
  const gsapReady = useGsapReady();

  useGSAP(() => {
    if (!gsapReady) {
      return;
    }

    if (prefersReducedMotion()) {
      document.documentElement.classList.add("reduced-motion");
      return;
    }

    ScrollTrigger.config({ ignoreMobileResize: true });

    const finePointer = window.matchMedia("(pointer: fine)").matches;
    const sectionPoses =
      window.innerWidth < 768 ? MOBILE_SECTION_POSES : SECTION_POSES;

    const anchors = document.querySelectorAll<HTMLAnchorElement>(
      "header nav a, .brand, [aria-label='Mobile'] a",
    );
    const onNavClick = (event: Event) => {
      const anchor = event.currentTarget as HTMLAnchorElement;
      const href = anchor.getAttribute("href");
      if (!href?.startsWith("#")) {
        return;
      }

      const target = document.querySelector(href);
      if (target) {
        event.preventDefault();
        scrollTo(target as HTMLElement);
      }
    };

    anchors.forEach((anchor) => anchor.addEventListener("click", onNavClick));

    const onHeroClick = () => {
      const bridge = getThreeBridge();
      gsap.fromTo(
        bridge.state,
        { flash: 3 },
        { flash: 0, duration: 1.3, ease: "power3.out" },
      );
    };

    const name = document.querySelector(".name");
    const nx = name
      ? gsap.quickTo(name, "x", { duration: 1, ease: "power3" })
      : null;
    const ny = name
      ? gsap.quickTo(name, "y", { duration: 1, ease: "power3" })
      : null;

    const onPointerMove = (event: PointerEvent) => {
      nx?.((event.clientX / window.innerWidth - 0.5) * -34);
      ny?.((event.clientY / window.innerHeight - 0.5) * -18);
    };

    const hero = document.getElementById("hero");
    hero?.addEventListener("click", onHeroClick);
    if (nx && ny && finePointer) {
      window.addEventListener("pointermove", onPointerMove);
    }

    const ctx = gsap.context(() => {
      if (hero) {
        gsap.to(".name", {
          yPercent: -22,
          ease: "none",
          immediateRender: false,
          scrollTrigger: {
            trigger: hero,
            start: "top top",
            end: "bottom top",
            scrub: true,
            invalidateOnRefresh: true,
          },
        });

        gsap.to(".foot", {
          opacity: 0,
          ease: "none",
          immediateRender: false,
          scrollTrigger: {
            trigger: hero,
            start: "top top",
            end: "60% top",
            scrub: true,
            invalidateOnRefresh: true,
          },
        });
      }

      (Object.keys(sectionPoses) as SectionPoseId[]).forEach((sectionId) => {
        const section = document.getElementById(sectionId);
        if (!section) {
          return;
        }

        ScrollTrigger.create({
          trigger: section,
          start: "top 55%",
          end: "bottom 55%",
          onToggle(self) {
            if (self.isActive) {
              gsap.to(getThreeBridge().state, {
                ...sectionPoses[sectionId],
                duration: 1.4,
                ease: "power3.out",
                overwrite: true,
              });
            }
          },
        });
      });

      const experience = document.getElementById("experience");
      const spineProgress = document.querySelector(".experience-spine-progress");
      if (experience && spineProgress) {
        gsap.to(spineProgress, {
          scaleY: 1,
          ease: "none",
          immediateRender: false,
          scrollTrigger: {
            trigger: experience,
            start: "top 70%",
            end: "bottom 30%",
            scrub: true,
            invalidateOnRefresh: true,
          },
        });

        gsap.from(".experience-card", {
          opacity: 0,
          y: 48,
          stagger: 0.14,
          duration: 0.9,
          ease: "power3.out",
          immediateRender: false,
          scrollTrigger: {
            trigger: experience,
            start: "top 80%",
          },
        });
      }

      const groups = document.querySelector(".groups");
      if (groups) {
        gsap.from(groups.querySelectorAll(":scope > div"), {
          opacity: 0,
          y: 40,
          stagger: 0.12,
          duration: 0.9,
          ease: "power3.out",
          immediateRender: false,
          scrollTrigger: {
            trigger: groups,
            start: "top 85%",
          },
        });
      }

      const contact = document.getElementById("contact");
      const contactHeading = contact?.querySelector("h2");
      if (contact && contactHeading) {
        gsap.from(contactHeading, {
          yPercent: 30,
          opacity: 0,
          duration: 1.2,
          ease: "expo.out",
          immediateRender: false,
          scrollTrigger: {
            trigger: contact,
            start: "top 60%",
          },
        });
      }
    });

    requestAnimationFrame(() => ScrollTrigger.refresh());

    return () => {
      anchors.forEach((anchor) => anchor.removeEventListener("click", onNavClick));
      hero?.removeEventListener("click", onHeroClick);
      if (nx && ny && finePointer) {
        window.removeEventListener("pointermove", onPointerMove);
      }
      ctx.revert();
    };
  }, [scrollTo, gsapReady]);

  return (
    <>
      <BootPreloader />
      <ScrollProgressBar />
      <CustomCursor />
      <SplitTextReveal selector=".name" />
      <WordRevealText id="say" />
      {children}
    </>
  );
}