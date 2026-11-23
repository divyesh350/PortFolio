"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import Lenis from "lenis";
import { ScrollTrigger } from "gsap/ScrollTrigger";

gsap.registerPlugin(ScrollTrigger);
import {
  createContext,
  useContext,
  useMemo,
  useRef,
  type ReactNode,
} from "react";

interface SmoothScrollContextValue {
  scrollTo: (target: string | HTMLElement | number) => void;
  velocity: number;
}

const SmoothScrollContext = createContext<SmoothScrollContextValue | null>(
  null,
);

export function useSmoothScroll() {
  const context = useContext(SmoothScrollContext);

  if (!context) {
    throw new Error("useSmoothScroll must be used within SmoothScrollProvider");
  }

  return context;
}

interface SmoothScrollProviderProps {
  children: ReactNode;
}

export function SmoothScrollProvider({ children }: SmoothScrollProviderProps) {
  const lenisRef = useRef<Lenis | null>(null);
  const velocityRef = useRef(0);

  useGSAP(() => {
  if (typeof window === "undefined") {
    return;
  }

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const coarsePointer = window.matchMedia("(pointer: coarse)").matches;

    if (reducedMotion || coarsePointer) {
      return;
    }

    const lenis = new Lenis();
    lenisRef.current = lenis;

    ScrollTrigger.scrollerProxy(document.documentElement, {
      scrollTop(value?: number) {
        if (typeof value === "number") {
          lenis.scrollTo(value, { immediate: true });
        }
        return lenis.scroll;
      },
      getBoundingClientRect() {
        return {
          top: 0,
          left: 0,
          width: window.innerWidth,
          height: window.innerHeight,
        };
      },
    });

    const onRefresh = () => {
      lenis.resize();
    };

    ScrollTrigger.addEventListener("refresh", onRefresh);

    lenis.on("scroll", (event: { velocity: number }) => {
      velocityRef.current = event.velocity;
      gsap.to(".row", {
        skewX: gsap.utils.clamp(-8, 8, event.velocity * -0.5),
        duration: 0.4,
        overwrite: "auto",
      });
      ScrollTrigger.update();
    });

    const onTick = (time: number) => {
      lenis.raf(time * 1000);
    };

    gsap.ticker.add(onTick);
    gsap.ticker.lagSmoothing(0);

    return () => {
      ScrollTrigger.scrollerProxy(document.documentElement, {});
      ScrollTrigger.removeEventListener("refresh", onRefresh);
      gsap.ticker.remove(onTick);
      lenis.destroy();
      lenisRef.current = null;
    };
  }, []);

  const value = useMemo(
    () => ({
      scrollTo(target: string | HTMLElement | number) {
        if (lenisRef.current) {
          lenisRef.current.scrollTo(target);
          return;
        }

        if (typeof target === "number") {
          window.scrollTo({ top: target, behavior: "smooth" });
          return;
        }

        const element =
          typeof target === "string"
            ? document.querySelector(target)
            : target;

        if (element instanceof HTMLElement) {
          element.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      },
      get velocity() {
        return velocityRef.current;
      },
    }),
    [],
  );

  return (
    <SmoothScrollContext.Provider value={value}>
      {children}
    </SmoothScrollContext.Provider>
  );
}