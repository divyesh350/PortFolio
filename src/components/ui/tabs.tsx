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
        "mb-5 flex w-full gap-1 rounded-lg border border-cd-line bg-cd-bg p-1 sm:inline-flex sm:w-auto",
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
        "min-h-8 flex-1 cursor-pointer rounded-md px-3 py-1 text-compact font-medium text-cd-muted transition-colors hover:text-cd-text data-[state=active]:bg-cd-surface data-[state=active]:text-cd-text sm:flex-none",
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
