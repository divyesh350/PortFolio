/**
 * @file tabs.tsx
 * @description Radix Tabs styled with Command Deck v9 underline/surface tokens.
 */

"use client";

import * as TabsPrimitive from "@radix-ui/react-tabs";
import { cn } from "@/lib/cn";

export const Tabs = TabsPrimitive.Root;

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
        "mb-5 flex w-full gap-1 rounded-lg border border-[var(--cd-line,#222226)] bg-[var(--cd-bg,#0b0b0c)] p-1 sm:inline-flex sm:w-auto",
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
        "min-h-8 flex-1 rounded-md px-3 py-1 text-[13px] font-medium text-[var(--cd-muted,#9b9ba3)] transition-colors data-[state=active]:bg-[var(--cd-surface,#111113)] data-[state=active]:text-[var(--cd-text,#e9e9e7)] hover:text-[var(--cd-text,#e9e9e7)] sm:flex-none cursor-pointer",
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
