/**
 * @file jarvis-ui.ts
 * @description Shared ephemeral UI-only Zustand store for the JARVIS 2.0 command deck.
 * Remote server state belongs in TanStack Query / API hooks, never duplicated here.
 */

import { create } from "zustand";

export type JarvisDrawerView =
  "none" | "work" | "approval" | "task" | "context";

interface JarvisUiState {
  sidebarOpen: boolean;
  activeDrawer: JarvisDrawerView;
  selectedTaskId: string | null;
  selectedProposalId: string | null;
  taskFilterState: string;
  setSidebarOpen: (open: boolean) => void;
  openDrawer: (view: JarvisDrawerView, refId?: string | null) => void;
  closeDrawer: () => void;
  setTaskFilterState: (state: string) => void;
  resetOnAccountSwitch: () => void;
}

export const useJarvisUiStore = create<JarvisUiState>((set) => ({
  sidebarOpen: true,
  activeDrawer: "none",
  selectedTaskId: null,
  selectedProposalId: null,
  taskFilterState: "all",
  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  openDrawer: (view, refId = null) =>
    set({
      activeDrawer: view,
      selectedTaskId: view === "task" ? refId : null,
      selectedProposalId: view === "approval" ? refId : null,
    }),
  closeDrawer: () =>
    set({
      activeDrawer: "none",
      selectedTaskId: null,
      selectedProposalId: null,
    }),
  setTaskFilterState: (taskFilterState) => set({ taskFilterState }),
  resetOnAccountSwitch: () =>
    set({
      activeDrawer: "none",
      selectedTaskId: null,
      selectedProposalId: null,
      taskFilterState: "all",
    }),
}));
