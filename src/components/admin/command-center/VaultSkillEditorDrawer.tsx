"use client";

import { useState } from "react";

interface VaultSkillEditorDrawerProps {
  open: boolean;
  onClose: () => void;
  slug?: string;
}

export function VaultSkillEditorDrawer({
  open,
  onClose,
  slug,
}: VaultSkillEditorDrawerProps) {
  const [draft, setDraft] = useState("");

  if (!open) return null;

  return (
    <div
      className="fixed inset-y-0 right-0 z-50 w-full max-w-md border-l border-line bg-surface p-4"
      role="dialog"
      aria-label="Vault and skills editor"
    >
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-sm tracking-wide text-ink uppercase">
          Vault & skills editor
        </h2>
        <button
          type="button"
          className="font-mono text-xs text-ink-soft"
          onClick={onClose}
        >
          Close
        </button>
      </div>
      <p className="mb-2 text-xs text-ink-soft">
        {slug
          ? `90-Skills/${slug}/SKILL.md`
          : "JARVIS.md / 00-Routers (tenant path-jail)"}
      </p>
      <textarea
        className="h-64 w-full rounded-sm border border-line bg-bg p-2 font-mono text-xs text-ink"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder="Paste SKILL.md or router markdown…"
      />
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          className="rounded-sm border border-line px-3 py-1 text-xs uppercase"
          onClick={onClose}
        >
          Save
        </button>
      </div>
    </div>
  );
}
