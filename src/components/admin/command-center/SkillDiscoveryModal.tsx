"use client";

import { useState } from "react";

interface Proposal {
  title: string;
  slug: string;
  frequency: number;
  triggerPhrase: string;
  draftSkillMd: string;
}

export function SkillDiscoveryModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [loading, setLoading] = useState(false);

  if (!open) return null;

  async function runMiner(days: number) {
    setLoading(true);
    try {
      const res = await fetch("/api/jarvis/skills/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ logDays: days }),
      });
      const data = (await res.json()) as { proposals?: Proposal[] };
      setProposals(data.proposals ?? []);
    } finally {
      setLoading(false);
    }
  }

  return (
    <dialog
      open
      className="cd-surface z-modal fixed inset-8 overflow-auto rounded-sm border border-line p-6"
    >
      <header className="mb-4 flex items-center justify-between">
        <h2 className="text-sm tracking-wide uppercase">Discover Skills</h2>
        <button type="button" onClick={onClose}>
          Close
        </button>
      </header>
      <div className="flex gap-2">
        <button
          type="button"
          className="rounded-sm border border-line px-3 py-1 text-xs"
          onClick={() => void runMiner(30)}
        >
          Mine 30 days
        </button>
        <button
          type="button"
          className="rounded-sm border border-line px-3 py-1 text-xs"
          onClick={() => void runMiner(90)}
        >
          Mine 90 days
        </button>
      </div>
      {loading ? <p className="mt-4 text-xs text-cd-muted">Mining…</p> : null}
      <ul className="mt-4 space-y-3">
        {proposals.map((p) => (
          <li
            key={p.slug}
            className="rounded-sm border border-line p-3 text-xs"
          >
            <p className="font-medium">{p.title}</p>
            <p className="text-cd-muted">
              {p.triggerPhrase} · seen {p.frequency}×
            </p>
          </li>
        ))}
      </ul>
    </dialog>
  );
}
