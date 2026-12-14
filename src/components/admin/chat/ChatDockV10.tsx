"use client";

import { useState, useEffect } from "react";
import { Monitor, PanelRight, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { ChatContextPanelV10 } from "./ChatContextPanelV10";
import { LiveBrowserViewV10 } from "./LiveBrowserViewV10";
import type { LiveBrowserSessionView } from "@/components/admin/browser/LiveBrowserDock";
import type { JarvisProposalRecord } from "@/server/jarvis/proposal-repository";

interface ChatDockV10Props {
  open: boolean;
  onClose: () => void;
  activeTab: "context" | "browser";
  onTabChange: (tab: "context" | "browser") => void;
  pendingProposals: JarvisProposalRecord[];
  browserSession: LiveBrowserSessionView | null;
  onBrowserSessionUpdate: (session: LiveBrowserSessionView | null) => void;
  onPromptSelect?: (prompt: string) => void;
  isMobile?: boolean;
}

export function ChatDockV10({
  open,
  onClose,
  activeTab,
  onTabChange,
  pendingProposals,
  browserSession,
  onBrowserSessionUpdate,
  onPromptSelect,
  isMobile = false,
}: ChatDockV10Props) {
  const [width, setWidth] = useState(320);

  // Auto-switch to browser tab when session becomes active
  useEffect(() => {
    if (browserSession && activeTab === "context") {
      onTabChange("browser");
    }
  }, [browserSession, activeTab, onTabChange]);

  // Handle resize for desktop
  useEffect(() => {
    if (isMobile) return;
    const handleMouseMove = (e: MouseEvent) => {
      if (e.buttons === 1) {
        const newWidth = Math.min(
          640,
          Math.max(280, window.innerWidth - e.clientX),
        );
        setWidth(newWidth);
      }
    };
    const handleMouseUp = () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
    // We'll attach this to a resize handle if needed
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [isMobile]);

  if (!open) return null;

  const dockStyle = {
    position: isMobile ? "fixed" : ("static" as const),
    top: 0,
    right: 0,
    bottom: 0,
    zIndex: isMobile ? 40 : "auto",
    display: "flex",
    flexDirection: "column" as const,
    background: "var(--chat-bg)",
    borderLeft: "1px solid var(--chat-line)",
    width: isMobile ? "100%" : width,
    maxWidth: isMobile ? "100%" : "min(46%, 640px)",
    transition: isMobile ? "none" : "width 0.3s",
    boxShadow: isMobile ? "0 -4px 20px rgba(0,0,0,0.3)" : "none",
  } as React.CSSProperties;

  return (
    <aside
      aria-label="Live Dock"
      className={cn(
        "flex flex-col",
        isMobile
          ? "fixed inset-y-0 right-0 z-40"
          : "lg:static lg:z-auto lg:h-full",
      )}
      style={dockStyle}
    >
      {/* Top Tab Bar */}
      <div
        className="flex items-center justify-between gap-2 border-b px-3 py-2"
        style={{ borderColor: "var(--chat-line)" }}
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onTabChange("browser")}
            disabled={!browserSession}
            aria-pressed={activeTab === "browser"}
            className="flex items-center gap-1.5 rounded-sm px-2 py-1 font-mono text-xs transition-colors"
            style={{
              color:
                activeTab === "browser" ? "var(--chat-fg)" : "var(--chat-mut)",
              background:
                activeTab === "browser" ? "var(--chat-sub)" : "transparent",
              border:
                activeTab === "browser" ? "1px solid var(--chat-line)" : "none",
            }}
          >
            <Monitor className="size-3.5" />
            Browser
            {browserSession && (
              <Badge className="font-mono text-3xs" tone="default">
                Live
              </Badge>
            )}
          </button>
          <button
            type="button"
            onClick={() => onTabChange("context")}
            aria-pressed={activeTab === "context"}
            className="flex items-center gap-1.5 rounded-sm px-2 py-1 font-mono text-xs transition-colors"
            style={{
              color:
                activeTab === "context" ? "var(--chat-fg)" : "var(--chat-mut)",
              background:
                activeTab === "context" ? "var(--chat-sub)" : "transparent",
              border:
                activeTab === "context" ? "1px solid var(--chat-line)" : "none",
            }}
          >
            <PanelRight className="size-3.5" />
            Context
            {pendingProposals.length > 0 && (
              <Badge className="font-mono text-3xs" tone="signal" dot>
                {pendingProposals.length}
              </Badge>
            )}
          </button>
        </div>

        <div className="flex items-center gap-1">
          {!isMobile ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={onClose}
              aria-label="Collapse dock"
              style={{ height: "28px", padding: "0 8px" }}
            >
              <X className="size-3.5" />
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={onClose}
              aria-label="Close dock"
              style={{ height: "28px", padding: "0 8px" }}
            >
              <X className="size-3.5" />
            </Button>
          )}
        </div>
      </div>

      {/* Tab Panels */}
      <div className="flex-1 overflow-hidden">
        {activeTab === "context" ? (
          <ChatContextPanelV10
            pendingProposals={pendingProposals}
            onPromptSelect={onPromptSelect}
          />
        ) : browserSession ? (
          <LiveBrowserViewV10
            session={browserSession}
            onCollapse={onClose}
            onSwitchToContext={() => onTabChange("context")}
            onSessionUpdated={onBrowserSessionUpdate}
          />
        ) : (
          <div className="flex h-full items-center justify-center p-4 text-center">
            <p
              style={{
                font: "11px ui-monospace, Menlo, monospace",
                color: "var(--chat-mut)",
              }}
            >
              No active browser session
            </p>
          </div>
        )}
      </div>
    </aside>
  );
}
