"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AssistantMarkdown } from "@/components/admin/jarvis/assistant-markdown";
import type { ArtifactCard } from "./types";

interface ArtifactViewerModalProps {
  artifact: ArtifactCard | null;
  onClose: () => void;
  previewBase?: string;
}

export function ArtifactViewerModal({
  artifact,
  onClose,
  previewBase = "/api/jarvis/artifacts",
}: ArtifactViewerModalProps) {
  const [content, setContent] = useState<string | null>(null);

  useEffect(() => {
    if (!artifact) {
      return;
    }
    let cancelled = false;
    void fetch(`${previewBase}/${artifact.id}`)
      .then((r) => r.json())
      .then((data: { content?: string }) => {
        if (!cancelled) setContent(data.content ?? null);
      })
      .catch(() => {
        if (!cancelled) setContent(null);
      });
    return () => {
      cancelled = true;
    };
  }, [artifact, previewBase]);

  if (!artifact) {
    return null;
  }

  const isHtml = artifact.kind === "html" || artifact.kind === "micro_app";

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60">
      <div className="flex size-full max-w-xl flex-col border-l border-line bg-surface shadow-none">
        <header className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="font-display text-sm tracking-widest text-ink uppercase">
            {artifact.title}
          </h2>
          <button
            type="button"
            className="rounded-sm border border-line px-2 py-1 font-mono text-xs text-ink-soft hover:text-ink"
            onClick={onClose}
          >
            Close
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {isHtml ? (
            <iframe
              title={artifact.title}
              sandbox="allow-scripts allow-forms"
              referrerPolicy="no-referrer"
              className="h-[70vh] w-full border border-line bg-bg"
              src={`${previewBase}/${artifact.id}/preview`}
            />
          ) : (
            <AssistantMarkdown
              content={content ?? artifact.summary ?? "_Loading…_"}
            />
          )}
        </div>
        <footer className="flex gap-2 border-t border-line p-3">
          <Link
            href={`/admin/chat`}
            className="rounded-sm border border-line bg-surface px-2 py-1 font-mono text-xs text-ink"
          >
            Open in Chat
          </Link>
        </footer>
      </div>
    </div>
  );
}
