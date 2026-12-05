"use client";

import { useCallback } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { handleTabListKeyDown } from "@/components/ui/tabs";
import { cn } from "@/lib/cn";

export const KEYS_TAB_IDS = [
  "ai",
  "voice",
  "upstash",
  "telegram",
  "integrations",
  "browser",
] as const;

export type KeysTabId = (typeof KEYS_TAB_IDS)[number];

const TAB_LABELS: Record<KeysTabId, string> = {
  ai: "AI Keys",
  voice: "Voice & Search",
  upstash: "Upstash",
  telegram: "Telegram",
  integrations: "Integrations",
  browser: "Browser",
};

export function parseKeysTab(raw: string | null): KeysTabId {
  if (raw && (KEYS_TAB_IDS as readonly string[]).includes(raw)) {
    return raw as KeysTabId;
  }
  return "ai";
}

interface KeysSectionTabsProps {
  className?: string;
}

export function KeysSectionTabs({ className }: KeysSectionTabsProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const activeTab = parseKeysTab(searchParams.get("tab"));

  const setTab = useCallback(
    (tab: KeysTabId) => {
      const params = new URLSearchParams(searchParams.toString());
      if (tab === "ai") {
        params.delete("tab");
      } else {
        params.set("tab", tab);
      }
      const query = params.toString();
      router.replace(query ? `?${query}` : "?", { scroll: false });
    },
    [router, searchParams],
  );

  return (
    <nav
      role="tablist"
      aria-label="Keys sections"
      onKeyDown={(e) =>
        handleTabListKeyDown(e, KEYS_TAB_IDS, activeTab, setTab)
      }
      className={cn(
        "sticky top-0 z-20 -mx-1 border-b border-line bg-bg/95 px-1 py-2 backdrop-blur-md",
        className,
      )}
    >
      <div className="flex flex-wrap gap-2 overflow-x-auto">
        {KEYS_TAB_IDS.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`keys-tab-${id}`}
            aria-selected={activeTab === id}
            aria-controls={`keys-panel-${id}`}
            tabIndex={activeTab === id ? 0 : -1}
            onClick={() => setTab(id)}
            className={cn(
              "cursor-pointer rounded-md px-3 py-2 font-mono text-2xs font-bold tracking-wider uppercase transition-colors",
              "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
              activeTab === id
                ? "border border-line-strong bg-ink/10 text-ink"
                : "border border-transparent text-mute hover:bg-surface/50 hover:text-ink",
            )}
          >
            {TAB_LABELS[id]}
          </button>
        ))}
      </div>
    </nav>
  );
}

export function KeysTabPanel({
  tabId,
  activeTab,
  children,
}: {
  tabId: KeysTabId;
  activeTab: KeysTabId;
  children: React.ReactNode;
}) {
  if (activeTab !== tabId) return null;

  return (
    <div
      role="tabpanel"
      id={`keys-panel-${tabId}`}
      aria-labelledby={`keys-tab-${tabId}`}
      className="space-y-4"
    >
      {children}
    </div>
  );
}
