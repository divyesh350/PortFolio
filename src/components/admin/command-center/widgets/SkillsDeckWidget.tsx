"use client";

import { useState } from "react";
import { SkillDiscoveryModal } from "../SkillDiscoveryModal";
import type { SkillCard } from "../types";
import { WidgetShell } from "./MicroAppsWidget";

const MODELS = [
  "auto",
  "gemini-4-hydrogen",
  "openai/gpt-oss-120b",
  "mistral-small-2603",
  "fast",
];
const EFFORTS = ["low", "medium", "high", "xhigh"] as const;

export function SkillsDeckWidget({ skills }: { skills: SkillCard[] }) {
  const [log, setLog] = useState<string>("");
  const [discoverOpen, setDiscoverOpen] = useState(false);

  async function runSkill(skill: SkillCard, model: string, effort: string) {
    setLog(`Running /${skill.slug}…`);
    const res = await fetch(`/api/jarvis/skills/${skill.slug}/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelOverride: model, effortLevel: effort }),
    });
    if (!res.ok || !res.body) {
      const err = await res.json().catch(() => ({}));
      setLog(String(err.error ?? "Run failed"));
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.includes("event: done")) {
        setLog("Completed.");
        break;
      }
      if (buffer.includes("error_diagnostic")) {
        setLog("Run failed.");
        break;
      }
    }
  }

  return (
    <WidgetShell title="Skills Deck">
      <button
        type="button"
        className="mb-3 w-full rounded-sm border border-line px-2 py-1 text-3xs tracking-wide uppercase"
        onClick={() => setDiscoverOpen(true)}
      >
        ✦ Discover Skills
      </button>
      <SkillDiscoveryModal
        open={discoverOpen}
        onClose={() => setDiscoverOpen(false)}
      />
      <div className="space-y-3">
        {skills.map((skill) => (
          <SkillRunCard key={skill.slug} skill={skill} onRun={runSkill} />
        ))}
      </div>
      {log ? (
        <p className="mt-3 border-t border-line pt-2 font-mono text-xs text-ink-soft tabular-nums">
          {log}
        </p>
      ) : null}
    </WidgetShell>
  );
}

function SkillRunCard({
  skill,
  onRun,
}: {
  skill: SkillCard;
  onRun: (skill: SkillCard, model: string, effort: string) => void;
}) {
  const [model, setModel] = useState(skill.defaultModel);
  const [effort, setEffort] = useState(skill.defaultEffort);

  return (
    <div className="rounded-sm border border-line p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-medium text-ink">{skill.name}</p>
          <p className="text-xs text-ink-soft">/{skill.slug}</p>
        </div>
        <span className="text-3xs text-ink-soft uppercase">
          {skill.lastRunStatus ?? "—"}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <select
          className="rounded-sm border border-line bg-bg px-2 py-1 font-mono text-xs text-ink"
          value={model}
          onChange={(e) => setModel(e.target.value)}
        >
          {MODELS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <EffortPicker effort={effort} setEffort={setEffort} />
        <button
          type="button"
          className="rounded-sm bg-cd-btn-bg px-2 py-1 font-mono text-xs font-bold text-bg"
          onClick={() => onRun(skill, model, effort)}
        >
          Run
        </button>
      </div>
    </div>
  );
}

function EffortPicker({
  effort,
  setEffort,
}: {
  effort: string;
  setEffort: (v: string) => void;
}) {
  return (
    <div className="flex rounded-sm border border-line text-3xs uppercase">
      {EFFORTS.map((level) => (
        <button
          key={level}
          type="button"
          className={`px-2 py-1 ${effort === level ? "bg-cd-surface-2" : ""}`}
          onClick={() => setEffort(level)}
        >
          {level}
        </button>
      ))}
    </div>
  );
}
