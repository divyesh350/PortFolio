/**
 * @file shell-ui-store.ts
 * @description Scoped Zustand store for JARVIS Spatial shell presentation state:
 *              sidebar collapse, inspector overlay, command palette, theme/opaque
 *              mirror, and shared bottom stack offset (dock + composer + media bar).
 */

import { create } from "zustand";
import {
  OPAQUE_COOKIE_NAME,
  THEME_COOKIE_NAME,
  setCookiePreference,
  type JarvisThemePref,
} from "./shell-mode";

interface ShellUiState {
  sidebarCollapsed: boolean;
  inspectorOpen: boolean;
  inspectorRunId: string | null;
  commandOpen: boolean;
  mobileMoreOpen: boolean;
  keyboardOpen: boolean;
  themePref: JarvisThemePref;
  opaqueMode: boolean;
  bottomStackHeight: number;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebar: () => void;
  openInspectorForRun: (runId: string) => void;
  closeInspector: () => void;
  setCommandOpen: (open: boolean) => void;
  toggleCommand: () => void;
  setMobileMoreOpen: (open: boolean) => void;
  setKeyboardOpen: (open: boolean) => void;
  setThemePref: (pref: JarvisThemePref) => void;
  setOpaqueMode: (opaque: boolean) => void;
  setBottomStackHeight: (px: number) => void;
}

function applyThemeToDom(pref: JarvisThemePref): void {
  if (typeof document === "undefined") return;
  const root = document.getElementById("jarvis-spatial-root");
  if (!root) return;
  root.setAttribute("data-theme-pref", pref);
  const resolved =
    pref === "system"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : pref;
  root.setAttribute("data-theme", resolved);
}

export const useShellUiStore = create<ShellUiState>((set) => ({
  sidebarCollapsed: false,
  inspectorOpen: false,
  inspectorRunId: null,
  commandOpen: false,
  mobileMoreOpen: false,
  keyboardOpen: false,
  themePref: "system",
  opaqueMode: false,
  bottomStackHeight: 0,
  setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  openInspectorForRun: (runId) =>
    set({ inspectorOpen: true, inspectorRunId: runId }),
  closeInspector: () => set({ inspectorOpen: false, inspectorRunId: null }),
  setCommandOpen: (commandOpen) => set({ commandOpen }),
  toggleCommand: () => set((s) => ({ commandOpen: !s.commandOpen })),
  setMobileMoreOpen: (mobileMoreOpen) => set({ mobileMoreOpen }),
  setKeyboardOpen: (keyboardOpen) => set({ keyboardOpen }),
  setThemePref: (themePref) => {
    setCookiePreference(THEME_COOKIE_NAME, themePref);
    applyThemeToDom(themePref);
    set({ themePref });
  },
  setOpaqueMode: (opaqueMode) => {
    setCookiePreference(OPAQUE_COOKIE_NAME, opaqueMode ? "1" : "0");
    if (typeof document !== "undefined") {
      const root = document.getElementById("jarvis-spatial-root");
      if (root) root.setAttribute("data-opaque", opaqueMode ? "true" : "false");
    }
    set({ opaqueMode });
  },
  setBottomStackHeight: (bottomStackHeight) => set({ bottomStackHeight }),
}));
