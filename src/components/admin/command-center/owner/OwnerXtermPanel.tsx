"use client";

import { useEffect, useRef } from "react";

export function OwnerXtermPanel({
  sessionId,
  onClose,
}: {
  sessionId: string;
  onClose: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let term: import("@xterm/xterm").Terminal | null = null;
    void (async () => {
      const { Terminal } = await import("@xterm/xterm");
      await import("@xterm/xterm/css/xterm.css");
      if (!hostRef.current) return;
      term = new Terminal({
        cols: 100,
        rows: 16,
      });
      term.open(hostRef.current);
      term.write(`JARVIS HQ sandbox session ${sessionId}\r\n`);
      term.write(`Attach via wss://hq.../ws/owner/terminal/${sessionId}\r\n`);
    })();
    return () => {
      term?.dispose();
    };
  }, [sessionId]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-line px-3 py-1 text-3xs tracking-wide uppercase">
        <span>Owner terminal · {sessionId.slice(0, 8)}</span>
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
      <div ref={hostRef} className="min-h-0 flex-1 p-2" />
    </div>
  );
}
