"use client";

import { useState } from "react";
import { Sparkles } from "lucide-react";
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
  const [discoverOpen, setDiscoverOpen] = useState(false);

  return (
    <WidgetShell
      title="Skills Deck"
      icon={Sparkles}
      action={
        <button
          type="button"
          className="rounded-sm border border-line px-2 py-1 text-3xs tracking-wide whitespace-nowrap uppercase"
          onClick={() => setDiscoverOpen(true)}
        >
          ✦ Discover Skills
        </button>
      }
    >
      <SkillDiscoveryModal
        open={discoverOpen}
        onClose={() => setDiscoverOpen(false)}
      />
      {skills.length === 0 ? (
        <p className="text-sm text-ink-soft">
          Seeding starter skills… refresh in a moment.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {skills.map((skill) => (
            <SkillRunCard key={skill.slug} skill={skill} />
          ))}
        </div>
      )}
    </WidgetShell>
  );
}

function lifecyclePill(skill: SkillCard) {
  const stage = (skill.lifecycleStage ?? "testing").toLowerCase();
  if (stage === "testing") return `TESTING ${skill.testSuccessCount ?? 0}/3`;
  return stage.toUpperCase();
}

function SkillRunCard({ skill }: { skill: SkillCard }) {
  const [model, setModel] = useState(skill.defaultModel);
  const [effort, setEffort] = useState(skill.defaultEffort);
  const [log, setLog] = useState("");
  const [running, setRunning] = useState(false);

  async function run() {
    setRunning(true);
    setLog("Running…");
    try {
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
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const steps = [...buffer.matchAll(/"title":"([^"]{1,80})"/g)];
        if (steps.length) setLog(steps[steps.length - 1]![1]!);
        if (buffer.includes("event: done")) {
          setLog("Completed.");
          break;
        }
        if (buffer.includes("error_diagnostic")) {
          setLog("Run failed.");
          break;
        }
      }
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="rounded-sm border border-line p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-medium text-ink">{skill.name}</p>
          <p className="text-xs text-ink-soft">/{skill.slug}</p>
        </div>
        <span className="shrink-0 rounded-sm border border-line px-1.5 py-0.5 font-mono text-3xs tracking-wide whitespace-nowrap uppercase">
          {lifecyclePill(skill)}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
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
          disabled={running}
          className="rounded-sm bg-cd-btn-bg px-2 py-1 font-mono text-xs font-bold text-bg disabled:opacity-50"
          onClick={() => void run()}
        >
          ▶ Run
        </button>
      </div>
      {log ? (
        <p className="mt-2 truncate font-mono text-3xs text-ink-soft tabular-nums">
          {log}
        </p>
      ) : null}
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
          className={`px-1.5 py-1 ${effort === level ? "bg-cd-surface-2" : ""}`}
          onClick={() => setEffort(level)}
        >
          {level === "medium" ? "med" : level}
        </button>
      ))}
    </div>
  );
}
