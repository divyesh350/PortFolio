import { Badge } from "@/components/ui/badge";
import type { SettingsWorkspace } from "./use-settings-workspace";

export default function DecisionIntelligencePanel({
  formData,
  setFormData,
  decisionHealth,
}: SettingsWorkspace) {
  const d = formData.decisionIntelligence;
  return (
    <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md">
      <h2 className="mb-1 font-mono text-3xs tracking-label text-cd-muted uppercase">
        Decision Intelligence
      </h2>
      <p className="mb-4 text-xs text-cd-text-soft">
        Perplexity Decider V1.3 routes turns via NVIDIA, with OpenRouter and
        Groq fallbacks. Shadow mode logs recommendations without changing
        routing.
      </p>
      <div className="mb-4">
        <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
          Swarm
        </label>
        <select
          value={formData.swarm.mode}
          onChange={(e) =>
            setFormData({
              ...formData,
              swarm: { ...formData.swarm, mode: e.target.value },
            })
          }
          className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none md:w-64"
        >
          <option value="off">Off (default)</option>
          <option value="auto">Auto (gate may start a swarm)</option>
        </select>
        <p className="mt-1 text-xs text-cd-text-soft">
          `/swarm` still forces a swarm while this stays off. Auto stays off
          until evals show a win.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div>
          <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
            Mode
          </label>
          <select
            value={d.mode}
            onChange={(e) =>
              setFormData({
                ...formData,
                decisionIntelligence: { ...d, mode: e.target.value },
              })
            }
            className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            <option value="shadow">Shadow (evaluate only)</option>
            <option value="auto">Auto (apply high-confidence)</option>
            <option value="off">Off (deterministic only)</option>
          </select>
        </div>
        <div>
          <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
            Choice confidence ≥
          </label>
          <input
            type="number"
            min={0.5}
            max={0.99}
            step={0.01}
            value={d.choiceConfidenceThreshold}
            onChange={(e) =>
              setFormData({
                ...formData,
                decisionIntelligence: {
                  ...d,
                  choiceConfidenceThreshold: Number(e.target.value),
                },
              })
            }
            className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          />
        </div>
        <div>
          <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
            Timeout (seconds)
          </label>
          <input
            type="number"
            min={1}
            max={8}
            step={0.5}
            value={d.timeoutSec}
            onChange={(e) =>
              setFormData({
                ...formData,
                decisionIntelligence: {
                  ...d,
                  timeoutSec: Number(e.target.value),
                },
              })
            }
            className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          />
        </div>
      </div>
      {decisionHealth ? (
        <div className="mt-4 flex flex-wrap gap-2">
          {Object.entries(decisionHealth).map(([provider, ok]) => (
            <Badge
              key={provider}
              tone={ok ? "ok" : "bad"}
              className="font-mono text-3xs uppercase"
            >
              {provider}: {ok ? "ok" : "down"}
            </Badge>
          ))}
        </div>
      ) : null}
    </section>
  );
}
