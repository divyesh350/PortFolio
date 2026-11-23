"use client";

import { usePersonalInfo } from "@/context/personal-info-context";
import { cn } from "@/lib/cn";

export function SiteHeader() {
  const { identity, navigation } = usePersonalInfo();

  return (
    <header className="fixed top-0 right-0 left-0 z-(--z-header) flex items-center justify-between px-(--gutter-x) pt-[calc(var(--safe-top)+20px)] pb-5 mix-blend-difference">
      <a
        href="#hero"
        className="brand font-display text-[1.3rem] font-black tracking-[0.06em] header-on-difference no-underline transition-[letter-spacing,opacity] duration-300 hover:tracking-widest hover:opacity-100"
      >
        {identity.brandMark}
      </a>
      <nav aria-label="Primary" className="flex gap-7">
        {navigation.map((item) => (
          <a
            key={item.href}
            href={item.href}
            className={cn(
              "nav-link header-on-difference relative text-[0.92rem] no-underline opacity-80 transition-[opacity,transform] duration-300 hover:opacity-100 hover:-translate-y-px",
              item.hideOnMobile && "nav-stack-link",
            )}
          >
            {item.label}
          </a>
        ))}
      </nav>
    </header>
  );
}