"use client";

import { useCallback, useEffect, useId, useState } from "react";

import { useSmoothScroll } from "@/components/motion/smooth-scroll-provider";
import { usePersonalInfo } from "@/context/personal-info-context";
import { cn } from "@/lib/cn";

export function SiteHeader() {
  const { identity, navigation } = usePersonalInfo();
  const { scrollTo } = useSmoothScroll();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuId = useId();

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
  }, []);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        closeMenu();
      }
    }

    function onResize() {
      if (window.innerWidth >= 768) {
        closeMenu();
      }
    }

    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);

    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };
  }, [menuOpen, closeMenu]);

  function handleNavClick(
    event: React.MouseEvent<HTMLAnchorElement>,
    href: string,
  ) {
    if (!href.startsWith("#")) {
      return;
    }

    const target = document.querySelector(href);
    if (target) {
      event.preventDefault();
      scrollTo(target as HTMLElement);
      closeMenu();
    }
  }

  return (
    <>
      <header className="fixed top-0 right-0 left-0 z-(--z-header) flex items-center justify-between px-(--gutter-x) pt-[calc(var(--safe-top)+20px)] pb-5 mix-blend-difference">
        <a
          href="#hero"
          onClick={(event) => handleNavClick(event, "#hero")}
          className="brand font-display text-brand-size font-black tracking-brand header-on-difference no-underline transition-[letter-spacing,opacity] duration-300 hover:tracking-widest hover:opacity-100"
        >
          {identity.brandMark}
        </a>

        <nav aria-label="Primary" className="hidden items-center gap-7 md:flex">
          {navigation.map((item) => (
            <a
              key={item.href}
              href={item.href}
              onClick={(event) => handleNavClick(event, item.href)}
              className="nav-link header-on-difference relative text-ui-nav no-underline opacity-80 transition-[opacity,transform] duration-300 hover:opacity-100 hover:-translate-y-px"
            >
              {item.label}
            </a>
          ))}
        </nav>

        <button
          type="button"
          className="header-on-difference flex h-11 min-w-11 items-center justify-center border border-line bg-bg/40 text-ui-nav backdrop-blur-sm transition-colors hover:border-red md:hidden"
          aria-expanded={menuOpen}
          aria-controls={menuId}
          aria-label={menuOpen ? "Close menu" : "Open menu"}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span className="sr-only">{menuOpen ? "Close" : "Menu"}</span>
          <span className="relative block h-3.5 w-5">
            <span
              className={cn(
                "absolute left-0 block h-px w-full bg-current transition-transform",
                menuOpen ? "top-1.5 rotate-45" : "top-0",
              )}
            />
            <span
              className={cn(
                "absolute top-1.5 left-0 block h-px w-full bg-current transition-opacity",
                menuOpen && "opacity-0",
              )}
            />
            <span
              className={cn(
                "absolute left-0 block h-px w-full bg-current transition-transform",
                menuOpen ? "top-1.5 -rotate-45" : "top-3",
              )}
            />
          </span>
        </button>
      </header>

      <div
        id={menuId}
        className={cn(
          "fixed inset-0 z-[calc(var(--z-header)+1)] flex flex-col bg-bg/95 px-(--gutter-x) pt-[calc(var(--safe-top)+88px)] pb-[calc(var(--safe-bottom)+32px)] backdrop-blur-md transition-opacity duration-300 md:hidden",
          menuOpen
            ? "pointer-events-auto opacity-100"
            : "pointer-events-none opacity-0",
        )}
        aria-hidden={!menuOpen}
      >
        <nav aria-label="Mobile" className="flex flex-col gap-6">
          {navigation.map((item) => (
            <a
              key={item.href}
              href={item.href}
              onClick={(event) => handleNavClick(event, item.href)}
              className="font-display text-4xl font-black uppercase text-ink no-underline transition-colors hover:text-red"
            >
              {item.label}
            </a>
          ))}
        </nav>
      </div>
    </>
  );
}
