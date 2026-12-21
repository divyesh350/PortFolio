import { Badge } from "@/components/ui/badge";
import type { SettingsWorkspace } from "./use-settings-workspace";
export default function ConnectorsPanel({ connectors }: SettingsWorkspace) {
  return (
    <>
      <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md">
        <h2 className="mb-3 font-mono text-3xs tracking-label text-cd-muted uppercase">
          Live Connector Health
        </h2>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {connectors.map((c) => (
            <div
              key={c.id}
              className="flex items-center justify-between gap-2 rounded-lg border border-cd-line bg-cd-bg/60 px-3 py-2"
            >
              <div className="min-w-0">
                <div className="truncate text-xs font-medium text-cd-text">
                  {c.name}
                </div>
                <div className="truncate font-mono text-3xs text-cd-muted">
                  {c.healthDetail}
                </div>
              </div>
              <Badge
                dot
                tone={
                  c.status === "connected" || c.status === "running"
                    ? "ok"
                    : c.status === "degraded"
                      ? "signal"
                      : "default"
                }
              >
                {c.status}
              </Badge>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
