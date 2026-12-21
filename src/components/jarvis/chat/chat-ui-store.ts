/**
 * @file chat-ui-store.ts
 * @description Scoped Zustand store for interactive Chat UI state only
 *              (drawer tab, expanded paste cards, import modal, scroll pinning,
 *              windowed message count). Never stores server data or credentials.
 */

import { create } from "zustand";

export type ContextDrawerTab = "memory" | "agents" | "approvals" | "sources";

interface ChatUiState {
  contextDrawerOpen: boolean;
  contextDrawerTab: ContextDrawerTab;
  importDialogOpen: boolean;
  importSeedText: string;
  expandedPasteIds: Record<string, boolean>;
  pinnedToBottom: boolean;
  visibleCount: number;
  setContextDrawerOpen: (open: boolean) => void;
  toggleContextDrawer: (tab?: ContextDrawerTab) => void;
  setContextDrawerTab: (tab: ContextDrawerTab) => void;
  openImportDialog: (seedText?: string) => void;
  closeImportDialog: () => void;
  togglePasteExpanded: (id: string) => void;
  setPinnedToBottom: (pinned: boolean) => void;
  showEarlierMessages: (step?: number) => void;
  resetVisibleCount: () => void;
}

export const INITIAL_VISIBLE_MESSAGES = 80;

export const useChatUiStore = create<ChatUiState>((set) => ({
  contextDrawerOpen: false,
  contextDrawerTab: "memory",
  importDialogOpen: false,
  importSeedText: "",
  expandedPasteIds: {},
  pinnedToBottom: true,
  visibleCount: INITIAL_VISIBLE_MESSAGES,
  setContextDrawerOpen: (open) => set({ contextDrawerOpen: open }),
  toggleContextDrawer: (tab) =>
    set((s) =>
      tab
        ? s.contextDrawerOpen && s.contextDrawerTab === tab
          ? { contextDrawerOpen: false }
          : { contextDrawerOpen: true, contextDrawerTab: tab }
        : { contextDrawerOpen: !s.contextDrawerOpen },
    ),
  setContextDrawerTab: (tab) =>
    set({ contextDrawerTab: tab, contextDrawerOpen: true }),
  openImportDialog: (seedText = "") =>
    set({ importDialogOpen: true, importSeedText: seedText }),
  closeImportDialog: () => set({ importDialogOpen: false, importSeedText: "" }),
  togglePasteExpanded: (id) =>
    set((s) => ({
      expandedPasteIds: {
        ...s.expandedPasteIds,
        [id]: !s.expandedPasteIds[id],
      },
    })),
  setPinnedToBottom: (pinned) => set({ pinnedToBottom: pinned }),
  showEarlierMessages: (step = 100) =>
    set((s) => ({ visibleCount: s.visibleCount + step })),
  resetVisibleCount: () => set({ visibleCount: INITIAL_VISIBLE_MESSAGES }),
}));
