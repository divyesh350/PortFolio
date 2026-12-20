/**
 * @file tabs.tsx
 * @description Radix Tabs styled with Command Deck v9 underline/surface tokens.
 */

"use client";

import * as TabsPrimitive from "@radix-ui/react-tabs";
import type { KeyboardEvent } from "react";
import { cn } from "@/lib/cn";

export const Tabs = TabsPrimitive.Root;

/**
 * Keyboard roving-focus + automatic activation handler for custom ARIA tablists
 * (ArrowLeft, ArrowRight, Home, End). Ensures every admin tablist matches
 * WAI-ARIA keyboard behavior without duplicating key-handling code.
 */
export function handleTabListKeyDown<T extends string>(
  event: KeyboardEvent<HTMLElement>,
  tabIds: readonly T[],
  currentId: T,
  onSelect: (nextId: T) => void,
): void {
  if (tabIds.length === 0) return;
  const currentIndex = tabIds.indexOf(currentId);
  if (currentIndex === -1) return;

  let nextIndex: number | null = null;
  if (event.key === "ArrowRight") {
    nextIndex = (currentIndex + 1) % tabIds.length;
  } else if (event.key === "ArrowLeft") {
    nextIndex = (currentIndex - 1 + tabIds.length) % tabIds.length;
  } else if (event.key === "Home") {
    nextIndex = 0;
  } else if (event.key === "End") {
    nextIndex = tabIds.length - 1;
  }

  if (nextIndex === null) return;
  event.preventDefault();
  const nextId = tabIds[nextIndex];
  if (!nextId) return;
  onSelect(nextId);

  const tabElements =
    event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]');
  tabElements[nextIndex]?.focus();
}

export function TabsList({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <TabsPrimitive.List
      className={cn(
        "mb-5 flex max-w-full gap-1 overflow-x-auto rounded-lg border border-cd-line bg-cd-bg p-1 sm:inline-flex sm:w-auto",
        className,
      )}
    >
      {children}
    </TabsPrimitive.List>
  );
}

export function TabsTrigger({
  children,
  value,
  className,
}: {
  children: React.ReactNode;
  value: string;
  className?: string;
}) {
  return (
    <TabsPrimitive.Trigger
      value={value}
      className={cn(
        "min-h-11 shrink-0 cursor-pointer rounded-md px-3 py-1 text-compact font-medium whitespace-nowrap text-cd-muted transition-colors hover:text-cd-text focus-visible:outline-2 focus-visible:-outline-offset-2 data-[state=active]:bg-cd-surface data-[state=active]:text-cd-text sm:min-h-9 sm:flex-none",
        className,
      )}
    >
      {children}
    </TabsPrimitive.Trigger>
  );
}

export function TabsContent({
  children,
  value,
}: {
  children: React.ReactNode;
  value: string;
}) {
  return (
    <TabsPrimitive.Content value={value} className="space-y-4">
      {children}
    </TabsPrimitive.Content>
  );
}

export function PanelLoading() {
  return (
    <div
      className="flex items-center gap-3 rounded-xl border border-cd-line p-5 text-sm text-cd-muted"
      role="status"
    >
      <span
        aria-hidden
        className="size-4 rounded-full border-2 border-cd-line border-t-cd-text motion-safe:animate-spin"
      />
      Loading…
    </div>
  );
}
