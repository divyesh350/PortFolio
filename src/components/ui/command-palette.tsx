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
      className="fixed inset-0 z-[80] flex items-start justify-center bg-black/75 px-4 pt-[14vh] backdrop-blur-[2px]"
      onClick={closePalette}
    >
      <div
        className="admin-command-deck w-full max-w-[540px] overflow-hidden rounded-xl border border-[var(--cd-line-strong,#2e2e33)] bg-[var(--cd-surface,#111113)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <Command label="Command Deck Navigation & Actions" className="w-full">
          <div className="flex items-center gap-2.5 border-b border-[var(--cd-line,#222226)] px-4 py-3">
            <Search
              className="size-4 shrink-0 text-[var(--cd-faint,#7d7d86)]"
              aria-hidden="true"
            />
            <Command.Input
              autoFocus
              value={search}
              onValueChange={setSearch}
              placeholder="Jump to a screen, ask JARVIS, or create a task..."
              className="w-full bg-transparent text-sm text-[var(--cd-text,#e9e9e7)] placeholder:text-[var(--cd-faint,#7d7d86)] focus:outline-none"
            />
            <kbd className="rounded border border-[var(--cd-line-strong,#2e2e33)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--cd-faint,#7d7d86)]">
              ESC
            </kbd>
          </div>

          <Command.List className="max-h-[340px] overflow-y-auto p-2 text-[13px]">
            <Command.Empty className="px-3 py-6 text-center text-xs text-[var(--cd-muted,#9b9ba3)]">
              No matching command. Press Enter to ask JARVIS in Chat.
            </Command.Empty>

            <Command.Group
              heading="Quick actions"
              className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:font-mono [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.06em] [&_[cmdk-group-heading]]:text-[var(--cd-faint,#7d7d86)]"
            >
              {onOpenNewTask ? (
                <Command.Item
                  value="new task create add todo"
                  onSelect={() => runAndClose(onOpenNewTask)}
                  className="flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-[var(--cd-text,#e9e9e7)] aria-selected:bg-[var(--cd-surface-2,#17171b)]"
                >
                  <span className="flex items-center gap-2.5">
                    <Plus className="size-3.5 text-[var(--cd-signal,#f5a524)]" />
                    <span>New task</span>
                  </span>
                  <kbd className="font-mono text-[11px] text-[var(--cd-faint,#7d7d86)]">
                    n
                  </kbd>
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
                  className="flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-[var(--cd-text,#e9e9e7)] aria-selected:bg-[var(--cd-surface-2,#17171b)]"
                >
                  <span className="flex items-center gap-2.5">
                    <MessageSquare className="size-3.5 text-[var(--cd-text,#e9e9e7)]" />
                    <span>Ask JARVIS: &ldquo;{search.trim()}&rdquo;</span>
                  </span>
                  <ArrowRight className="size-3.5 text-[var(--cd-muted,#9b9ba3)]" />
                </Command.Item>
              ) : null}

              {onOpenShortcuts ? (
                <Command.Item
                  value="keyboard shortcuts help hotkeys"
                  onSelect={() => runAndClose(onOpenShortcuts)}
                  className="flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-[var(--cd-text,#e9e9e7)] aria-selected:bg-[var(--cd-surface-2,#17171b)]"
                >
                  <span className="flex items-center gap-2.5">
                    <Keyboard className="size-3.5 text-[var(--cd-muted,#9b9ba3)]" />
                    <span>Keyboard shortcuts</span>
                  </span>
                  <kbd className="font-mono text-[11px] text-[var(--cd-faint,#7d7d86)]">
                    ?
                  </kbd>
                </Command.Item>
              ) : null}
            </Command.Group>

            <Command.Group
              heading="Navigate"
              className="mt-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:font-mono [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.06em] [&_[cmdk-group-heading]]:text-[var(--cd-faint,#7d7d86)]"
            >
              {allNavItems.map((item) => {
                const chord = ADMIN_HOTKEYS.find((h) => h.href === item.href);
                return (
                  <Command.Item
                    key={item.href}
                    value={`${item.label} ${item.groupLabel} ${item.href}`}
                    onSelect={() => runAndClose(() => onNavigate(item.href))}
                    className="flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-[var(--cd-text,#e9e9e7)] aria-selected:bg-[var(--cd-surface-2,#17171b)]"
                  >
                    <span className="flex items-center gap-2.5">
                      <span>{item.label}</span>
                      <span className="text-[11px] text-[var(--cd-faint,#7d7d86)]">
                        {item.groupLabel}
                      </span>
                    </span>
                    {chord ? (
                      <kbd className="font-mono text-[11px] text-[var(--cd-faint,#7d7d86)]">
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
