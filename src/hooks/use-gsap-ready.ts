import { useEffect, useState } from "react";

/**
 * Returns true only after this component has mounted and two animation frames
 * have elapsed, preventing GSAP inline styles from mutating DOM nodes before
 * React hydration completes across streaming/Suspense boundaries.
 */
export function useGsapReady(): boolean {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let frame1 = 0;
    let frame2 = 0;

    frame1 = requestAnimationFrame(() => {
      frame2 = requestAnimationFrame(() => {
        setReady(true);
      });
    });

    return () => {
      cancelAnimationFrame(frame1);
      cancelAnimationFrame(frame2);
    };
  }, []);

  return ready;
}
