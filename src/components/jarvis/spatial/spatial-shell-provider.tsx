"use client";

/**
 * @file spatial-shell-provider.tsx
 * @description Client provider for `.jarvis-spatial` managing system theme
 *              sync, Cmd/Ctrl+K command palette shortcut, and mobile keyboard
 *              visibility detection via visualViewport.
 */

import dynamic from "next/dynamic";
import { SpatialModeContext } from "./use-is-spatial";
import { useEffect, type ReactNode } from "react";
import type { JarvisThemePref } from "@/lib/jarvis/shell-mode";
import { useShellUiStore } from "@/lib/jarvis/shell-ui-store";

const SpatialCommandPalette = dynamic(
  () =>
    import("./spatial-command-palette").then((m) => m.SpatialCommandPalette),
  { ssr: false },
);

export function SpatialShellProvider({
  initialThemePref,
  initialOpaqueMode,
  children,
}: {
  initialThemePref: JarvisThemePref;
  initialOpaqueMode: boolean;
  children: ReactNode;
}) {
  const commandOpen = useShellUiStore((s) => s.commandOpen);
  const toggleCommand = useShellUiStore((s) => s.toggleCommand);
  const setKeyboardOpen = useShellUiStore((s) => s.setKeyboardOpen);

  useEffect(() => {
    useShellUiStore.setState({
      themePref: initialThemePref,
      opaqueMode: initialOpaqueMode,
    });
  }, [initialOpaqueMode, initialThemePref]);

  // Keep `data-theme` in sync when user chooses "system"
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      const { themePref } = useShellUiStore.getState();
      if (themePref !== "system") return;
      const root = document.getElementById("jarvis-spatial-root");
      if (root) root.setAttribute("data-theme", mq.matches ? "dark" : "light");
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  // Global Cmd/Ctrl+K shortcut
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        toggleCommand();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleCommand]);

  // Detect software keyboard on compact viewports to hide obstructing bottom dock
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const onResize = () => {
      const focused = document.activeElement;
      const editing =
        focused instanceof HTMLElement &&
        focused.matches("input, textarea, [contenteditable=true]");
      setKeyboardOpen(editing && vv.height < window.innerHeight * 0.78);
    };
    vv.addEventListener("resize", onResize);
    document.addEventListener("focusin", onResize);
    document.addEventListener("focusout", onResize);
    return () => {
      vv.removeEventListener("resize", onResize);
      document.removeEventListener("focusin", onResize);
      document.removeEventListener("focusout", onResize);
    };
  }, [setKeyboardOpen]);

  return (
    <SpatialModeContext.Provider value={true}>
      {children}
      {commandOpen ? <SpatialCommandPalette /> : null}
    </SpatialModeContext.Provider>
  );
}
