"use client";

/**
 * @file spatial-command-palette.tsx
 * @description Cmd/Ctrl+K command palette built on installed `cmdk`.
 *              Searches JARVIS pages and actions with scope labels.
 *              Escape restores focus; Cmd/Ctrl+Enter never approves pending writes.
 */

import { Command } from "cmdk";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import {
  Activity,
  Bot,
  Brain,
  Briefcase,
  CalendarDays,
  FileText,
  FolderOpen,
  Globe,
  Mail,
  MessageSquare,
  Search,
  Settings,
  Sparkles,
  SunMedium,
  Users,
  X,
} from "lucide-react";
import { useShellUiStore } from "@/lib/jarvis/shell-ui-store";

const PALETTE_ITEMS = [
  { group: "Primary", label: "Today", href: "/today", icon: SunMedium },
  { group: "Primary", label: "Chat", href: "/chat", icon: MessageSquare },
  { group: "Primary", label: "Agent runs", href: "/tasks", icon: Activity },
  { group: "Primary", label: "Life OS", href: "/life-os", icon: CalendarDays },
  { group: "Primary", label: "Library", href: "/artifacts", icon: FolderOpen },
  { group: "Knowledge", label: "Brain", href: "/brain", icon: Brain },
  { group: "Knowledge", label: "Obsidian", href: "/obsidian", icon: FileText },
  { group: "Work", label: "Mail", href: "/mail", icon: Mail },
  { group: "Work", label: "Browser", href: "/browser", icon: Globe },
  { group: "Jobs", label: "Career", href: "/career", icon: Briefcase },
  { group: "Jobs", label: "Recruiter", href: "/recruiter", icon: Users },
  { group: "Manage", label: "Agents", href: "/agents", icon: Bot },
  { group: "Manage", label: "Skills", href: "/skills", icon: Sparkles },
  { group: "Manage", label: "Settings", href: "/settings", icon: Settings },
] as const;

export function SpatialCommandPalette() {
  const router = useRouter();
  const setCommandOpen = useShellUiStore((s) => s.setCommandOpen);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setCommandOpen(false);
        return;
      }
      // Guardrail: Cmd/Ctrl+Enter never approves a pending write
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      previousFocusRef.current?.focus?.();
    };
  }, [setCommandOpen]);

  const groups = ["Primary", "Knowledge", "Work", "Jobs", "Manage"] as const;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Search JARVIS"
      className="fixed inset-0 z-50 flex items-start justify-center bg-(--jv-scrim) px-4 pt-[12vh]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setCommandOpen(false);
      }}
    >
      <Command
        className="jv-d4 w-full max-w-palette overflow-hidden rounded-(--jv-radius-sheet) text-jv-ink"
        label="Search pages, runs, and workspaces"
      >
        <div className="flex items-center gap-2.5 border-b border-jv-line px-4 py-3">
          <Search
            className="size-4 shrink-0 text-jv-muted"
            aria-hidden="true"
          />
          <Command.Input
            autoFocus
            placeholder="Search pages, workspaces, and tools…"
            className="w-full bg-transparent text-base text-jv-ink outline-none placeholder:text-jv-muted"
          />
          <button
            type="button"
            onClick={() => setCommandOpen(false)}
            aria-label="Close search"
            className="grid size-9 shrink-0 place-items-center rounded-full text-jv-muted hover:bg-jv-well hover:text-jv-ink"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <Command.List className="max-h-[55vh] overflow-y-auto p-2">
          <Command.Empty className="px-4 py-8 text-center text-sm text-jv-muted">
            No matching workspace found.
          </Command.Empty>
          {groups.map((group) => (
            <Command.Group
              key={group}
              heading={group}
              className="**:[[cmdk-group-heading]]:px-3 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:font-mono **:[[cmdk-group-heading]]:text-[11px] **:[[cmdk-group-heading]]:tracking-wider **:[[cmdk-group-heading]]:text-jv-muted **:[[cmdk-group-heading]]:uppercase"
            >
              {PALETTE_ITEMS.filter((item) => item.group === group).map(
                (item) => {
                  const Icon = item.icon;
                  return (
                    <Command.Item
                      key={item.href}
                      value={`${item.label} ${item.group}`}
                      onSelect={() => {
                        setCommandOpen(false);
                        router.push(item.href);
                      }}
                      className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-sm text-jv-ink data-[selected=true]:bg-jv-accent-soft data-[selected=true]:text-jv-accent"
                    >
                      <Icon className="size-4 shrink-0" aria-hidden="true" />
                      <span>{item.label}</span>
                    </Command.Item>
                  );
                },
              )}
            </Command.Group>
          ))}
        </Command.List>
      </Command>
    </div>
  );
}
