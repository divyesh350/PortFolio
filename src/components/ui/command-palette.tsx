/**
 * @file command-palette.tsx
 * @description Command Deck global `⌘K` CommandPalette powered by `cmdk`.
 *              Supports instant route navigation, new task quick-add, quick chat prompts,
 *              and keyboard-shortcut help disclosure.
 */

"use client";

import { useState } from "react";
import { Command } from "cmdk";
import {
  ArrowRight,
  Keyboard,
  MessageSquare,
  Plus,
  Search,
} from "lucide-react";
import { ADMIN_NAV_GROUPS } from "@/components/admin/admin-nav";
import { ADMIN_HOTKEYS } from "@/lib/hotkeys";

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNavigate: (href: string) => void;
  onOpenNewTask?: () => void;
  onOpenShortcuts?: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  onNavigate,
  onOpenNewTask,
  onOpenShortcuts,
}: CommandPaletteProps) {
  const [search, setSearch] = useState("");

  if (!open) return null;

  const allNavItems = ADMIN_NAV_GROUPS.flatMap((g) =>
    g.links.map((l) => ({ ...l, groupLabel: g.label })),
  );

  const closePalette = () => {
    setSearch("");
    onOpenChange(false);
  };

  const runAndClose = (fn: () => void) => {
    setSearch("");
    onOpenChange(false);
    fn();
  };

  return (
    <div
      className="fixed inset-0 z-80 flex items-start justify-center bg-black/75 px-4 pt-[14vh] backdrop-blur-[2px]"
      onClick={closePalette}
    >
      <div
        className="admin-command-deck w-full max-w-palette overflow-hidden rounded-xl border border-cd-line-strong bg-cd-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <Command label="Command Deck Navigation & Actions" className="w-full">
          <div className="flex items-center gap-2.5 border-b border-cd-line px-4 py-3">
            <Search
              className="size-4 shrink-0 text-cd-faint"
              aria-hidden="true"
            />
            <Command.Input
              autoFocus
              value={search}
              onValueChange={setSearch}
              placeholder="Jump to a screen, ask JARVIS, or create a task..."
              className="w-full bg-transparent text-sm text-cd-text placeholder:text-cd-faint focus:outline-hidden"
            />
            <kbd className="rounded-sm border border-cd-line-strong px-1.5 py-0.5 font-mono text-3xs text-cd-faint">
              ESC
            </kbd>
          </div>

          <Command.List className="max-h-[340px] overflow-y-auto p-2 text-compact">
            <Command.Empty className="px-3 py-6 text-center text-xs text-cd-muted">
              No matching command. Press Enter to ask JARVIS in Chat.
            </Command.Empty>

            <Command.Group
              heading="Quick actions"
              className="**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:font-mono **:[[cmdk-group-heading]]:text-3xs **:[[cmdk-group-heading]]:tracking-label **:[[cmdk-group-heading]]:text-cd-faint **:[[cmdk-group-heading]]:uppercase"
            >
              {onOpenNewTask ? (
                <Command.Item
                  value="new task create add todo"
                  onSelect={() => runAndClose(onOpenNewTask)}
                  className="flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-cd-text aria-selected:bg-cd-surface-2"
                >
                  <span className="flex items-center gap-2.5">
                    <Plus className="size-3.5 text-cd-text" />
                    <span>New task</span>
                  </span>
                  <kbd className="font-mono text-2xs text-cd-faint">n</kbd>
                </Command.Item>
              ) : null}

              {search.trim().length > 0 ? (
                <Command.Item
                  value={`ask jarvis ${search.trim()}`}
                  onSelect={() =>
                    runAndClose(() =>
                      onNavigate(
                        `/admin/chat?prompt=${encodeURIComponent(search.trim())}`,
                      ),
                    )
                  }
                  className="flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-cd-text aria-selected:bg-cd-surface-2"
                >
                  <span className="flex items-center gap-2.5">
                    <MessageSquare className="size-3.5 text-cd-text" />
                    <span>Ask JARVIS: &ldquo;{search.trim()}&rdquo;</span>
                  </span>
                  <ArrowRight className="size-3.5 text-cd-muted" />
                </Command.Item>
              ) : null}

              {onOpenShortcuts ? (
                <Command.Item
                  value="keyboard shortcuts help hotkeys"
                  onSelect={() => runAndClose(onOpenShortcuts)}
                  className="flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-cd-text aria-selected:bg-cd-surface-2"
                >
                  <span className="flex items-center gap-2.5">
                    <Keyboard className="size-3.5 text-cd-muted" />
                    <span>Keyboard shortcuts</span>
                  </span>
                  <kbd className="font-mono text-2xs text-cd-faint">?</kbd>
                </Command.Item>
              ) : null}
            </Command.Group>

            <Command.Group
              heading="Navigate"
              className="mt-1 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:font-mono **:[[cmdk-group-heading]]:text-3xs **:[[cmdk-group-heading]]:tracking-label **:[[cmdk-group-heading]]:text-cd-faint **:[[cmdk-group-heading]]:uppercase"
            >
              {allNavItems.map((item) => {
                const chord = ADMIN_HOTKEYS.find((h) => h.href === item.href);
                return (
                  <Command.Item
                    key={item.href}
                    value={`${item.label} ${item.groupLabel} ${item.href}`}
                    onSelect={() => runAndClose(() => onNavigate(item.href))}
                    className="flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-cd-text aria-selected:bg-cd-surface-2"
                  >
                    <span className="flex items-center gap-2.5">
                      <span>{item.label}</span>
                      <span className="text-2xs text-cd-faint">
                        {item.groupLabel}
                      </span>
                    </span>
                    {chord ? (
                      <kbd className="font-mono text-2xs text-cd-faint">
                        {chord.keys}
                      </kbd>
                    ) : null}
                  </Command.Item>
                );
              })}
            </Command.Group>
          </Command.List>
        </Command>
      </div>
    </div>
  );
}
