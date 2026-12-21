import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import type { BrowserWorkspace } from "./use-browser-workspace";
export default function ProvidersPanel({
  availableEngines,
  providerConfigs,
  toggleProvider,
}: BrowserWorkspace) {
  return (
    <>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {availableEngines.map((eng) => (
          <div
            key={eng.id}
            className="flex items-center justify-between gap-3 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md"
          >
            <div>
              <div className="flex items-center gap-2 text-sm font-medium text-cd-text">
                <span>{eng.name}</span>
                {eng.recommended ? <Badge tone="ok">Recommended</Badge> : null}
              </div>
              <div className="mt-1 font-mono text-3xs text-cd-muted">
                {eng.cost} · {eng.bestFor}
              </div>
              {eng.missingKey ? (
                <div className="mt-1 font-mono text-3xs text-cd-bad">
                  Configure {eng.missingKey} in Settings
                </div>
              ) : null}
            </div>
            <Badge dot tone={eng.configured ? "ok" : "default"}>
              {eng.configured ? "ready" : "unconfigured"}
            </Badge>
          </div>
        ))}
      </div>
      {providerConfigs.length > 0 ? (
        <div className="mt-4 divide-y divide-cd-line rounded-xl border border-cd-line bg-cd-surface/85">
          {providerConfigs.map((p) => (
            <div
              key={p.id}
              className="flex items-center justify-between px-5 py-3"
            >
              <span className="font-mono text-xs text-cd-text">
                {p.provider} (priority {p.priority})
              </span>
              <Switch
                checked={p.enabled}
                onCheckedChange={() => void toggleProvider(p)}
              />
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
