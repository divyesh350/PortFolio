"use client";

import dynamic from "next/dynamic";
import { useCallback, useState } from "react";

const XtermPanel = dynamic(
  () => import("./OwnerXtermPanel").then((m) => m.OwnerXtermPanel),
  {
    ssr: false,
    loading: () => <div className="h-48 animate-pulse bg-cd-surface-2" />,
  },
);

export function OwnerTerminalDrawer() {
  const [open, setOpen] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);

  const launch = useCallback(async (preset: string) => {
    const res = await fetch("/api/owner/terminal/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset }),
    });
    if (!res.ok) return;
    const data = (await res.json()) as { sessionId: string };
    setSessionId(data.sessionId);
    setOpen(true);
  }, []);

  return (
    <>
      <div className="flex flex-wrap gap-2 text-3xs tracking-wide uppercase">
        <button
          type="button"
          className="rounded-sm border border-line px-2 py-1"
          onClick={() => void launch("claude_code")}
        >
          Claude Code
        </button>
        <button
          type="button"
          className="rounded-sm border border-line px-2 py-1"
          onClick={() => void launch("codex")}
        >
          Codex
        </button>
        <button
          type="button"
          className="rounded-sm border border-line px-2 py-1"
          onClick={() => void launch("vault_shell")}
        >
          Vault Shell
        </button>
        <button
          type="button"
          className="rounded-sm border border-line px-2 py-1"
          onClick={() => setOpen((v) => !v)}
        >
          Terminal {open ? "▾" : "▸"}
        </button>
      </div>
      {open && sessionId ? (
        <div className="z-terminal fixed inset-x-0 bottom-0 h-[40vh] border-t border-line bg-cd-bg">
          <XtermPanel sessionId={sessionId} onClose={() => setOpen(false)} />
        </div>
      ) : null}
    </>
  );
}
