"use client";

import { useState } from "react";

interface OwnerSkill {
  slug: string;
  name: string;
  defaultEffort: string;
  lastRunStatus?: string | null;
}

export function OwnerSkillsDeckWidget({ skills }: { skills: OwnerSkill[] }) {
  const [running, setRunning] = useState<string | null>(null);

  async function runSkill(slug: string) {
    setRunning(slug);
    try {
      await fetch(`/api/owner/skills/${slug}/run`, { method: "POST" });
    } finally {
      setRunning(null);
    }
  }

  return (
    <div className="space-y-3">
      <h3 className="text-2xs tracking-widest text-ink-soft uppercase">
        Owner ops skills
      </h3>
      <ul className="space-y-2">
        {skills.map((skill) => (
          <li
            key={skill.slug}
            className="flex items-center justify-between gap-2 border-b border-line pb-2"
          >
            <div>
              <p className="text-sm text-ink">{skill.name}</p>
              <p className="font-mono text-2xs text-ink-soft">/{skill.slug}</p>
            </div>
            <button
              type="button"
              disabled={running === skill.slug}
              className="rounded-sm border border-line px-2 py-1 font-mono text-2xs uppercase"
              onClick={() => void runSkill(skill.slug)}
            >
              {running === skill.slug ? "…" : "Run"}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
