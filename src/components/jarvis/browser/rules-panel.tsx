import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ShieldCheck } from "lucide-react";
import type { BrowserWorkspace } from "./use-browser-workspace";
export default function RulesPanel({
  siteConfigs,
  toggleSiteMode,
}: BrowserWorkspace) {
  return (
    <>
      <div className="overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
        {siteConfigs.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<ShieldCheck className="size-4" aria-hidden="true" />}
              title="No site policies configured"
              description="Site allowlist modes and daily caps protect automated runs."
            />
          </div>
        ) : (
          <div className="divide-y divide-cd-line">
            {siteConfigs.map((cfg) => (
              <div
                key={cfg.site}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
              >
                <div>
                  <div className="text-sm font-medium text-cd-text">
                    {cfg.site}
                  </div>
                  <div className="font-mono text-3xs text-cd-muted">
                    Provider: {cfg.provider} · Daily cap: {cfg.dailyCap}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge dot tone={cfg.mode !== "off" ? "ok" : "default"}>
                    {cfg.mode}
                  </Badge>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void toggleSiteMode(cfg)}
                  >
                    {cfg.mode === "off" ? "Enable assist" : "Turn off"}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
