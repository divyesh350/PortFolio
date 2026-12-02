/**
 * @file hotkeys.ts
 * @description Command Deck keyboard shortcuts registry and global chord hook
 *              (`Cmd/Ctrl+K`, `?`, `/`, `n`, and `g <key>` go-to navigation chords).
 *
 * @responsibilities
 * - Provide one shared canonical shortcut table used by both `useAdminHotkeys` and `?` cheat-sheet.
 * - Ignore keystrokes cleanly when typing inside inputs, textareas, selects, or editable nodes.
 * - Support 800ms two-key `g` chord sequences matching the v9 keyboard-first workflow.
 *
 * @dependencies
 * - react: useEffect, useRef
 *
 * @usedBy
 * - src/components/admin/admin-shell.tsx
 * - src/components/shell/ShortcutsModal.tsx
 * - src/components/ui/command-palette.tsx
 *
 * @author Divyesh
 * @created 2026-12-02
 */

"use client";

import { useEffect, useRef } from "react";

export interface AdminHotkeyDef {
  keys: string;
  label: string;
  group: "Global" | "Go to";
  href?: string;
}

export const ADMIN_CHORD_ROUTES: Record<string, string> = {
  t: "/admin",
  c: "/admin/chat",
  o: "/admin/goals",
  k: "/admin/workspace",
  h: "/admin/habits",
  m: "/admin/finance",
  b: "/admin/brain",
  a: "/admin/schedules",
  s: "/admin/settings",
  p: "/admin/preferences",
};

export const ADMIN_HOTKEYS: readonly AdminHotkeyDef[] = [
  {
    keys: "⌘K",
    label: "Open command palette / quick capture",
    group: "Global",
  },
  { keys: "/", label: "Focus inline command bar", group: "Global" },
  { keys: "n", label: "New task", group: "Global" },
  { keys: "?", label: "Toggle keyboard shortcuts", group: "Global" },
  { keys: "g t", label: "Go to Today", group: "Go to", href: "/admin" },
  { keys: "g c", label: "Go to Chat", group: "Go to", href: "/admin/chat" },
  { keys: "g o", label: "Go to Goals", group: "Go to", href: "/admin/goals" },
  {
    keys: "g k",
    label: "Go to Tasks",
    group: "Go to",
    href: "/admin/workspace",
  },
  { keys: "g h", label: "Go to Habits", group: "Go to", href: "/admin/habits" },
  { keys: "g m", label: "Go to Money", group: "Go to", href: "/admin/finance" },
  { keys: "g b", label: "Go to Brain", group: "Go to", href: "/admin/brain" },
  {
    keys: "g a",
    label: "Go to Automations",
    group: "Go to",
    href: "/admin/schedules",
  },
  {
    keys: "g s",
    label: "Go to Connections",
    group: "Go to",
    href: "/admin/settings",
  },
  {
    keys: "g p",
    label: "Go to Preferences",
    group: "Go to",
    href: "/admin/preferences",
  },
];

export const ADMIN_FOCUS_COMMAND_EVENT = "jarvis:focus-command-input";
export const ADMIN_NEW_TASK_EVENT = "jarvis:open-new-task";

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}

export interface UseAdminHotkeysOptions {
  onNavigate: (href: string) => void;
  onToggleCommandPalette: () => void;
  onToggleShortcutsModal: () => void;
  onNewTask?: () => void;
  onFocusCommandInput?: () => void;
}

/**
 * Registers Command Deck v9 keyboard chords (`⌘K`, `?`, `/`, `n`, `g <key>`).
 */
export function useAdminHotkeys(options: UseAdminHotkeysOptions): void {
  const gPrefixExpiryRef = useRef<number>(0);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        gPrefixExpiryRef.current = 0;
        options.onToggleCommandPalette();
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      if (isEditableElement(event.target)) {
        return;
      }

      const key = event.key.toLowerCase();
      const now = Date.now();

      if (gPrefixExpiryRef.current > now) {
        gPrefixExpiryRef.current = 0;
        const destination = ADMIN_CHORD_ROUTES[key];
        if (destination) {
          event.preventDefault();
          options.onNavigate(destination);
          return;
        }
      }

      if (key === "g") {
        gPrefixExpiryRef.current = now + 800;
        return;
      }

      if (event.key === "?" || (event.shiftKey && key === "/")) {
        event.preventDefault();
        options.onToggleShortcutsModal();
        return;
      }

      if (key === "/") {
        const eventHandled = window.dispatchEvent(
          new CustomEvent(ADMIN_FOCUS_COMMAND_EVENT, { cancelable: true }),
        );
        if (!eventHandled || options.onFocusCommandInput) {
          event.preventDefault();
          options.onFocusCommandInput?.();
        }
        return;
      }

      if (key === "n") {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent(ADMIN_NEW_TASK_EVENT));
        options.onNewTask?.();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [options]);
}
