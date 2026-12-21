import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { formatIstDateTime } from "@/lib/ist-format";
import { Globe, Square, Trash2 } from "lucide-react";
import { ACTIVE_SESSION_STATUSES } from "./browser-model";
import type { BrowserWorkspace } from "./use-browser-workspace";
export default function SessionsPanel({
  isLoading,
  sessions,
  statusTone,
  setActiveSessionId,
  setLiveStatus,
  setActiveTab,
  sendControl,
  handleDeleteSession,
}: BrowserWorkspace) {
  return (
    <>
      <div className="overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
        {isLoading ? (
          <div className="p-8 text-center font-mono text-xs text-cd-muted">
            Loading sessions…
          </div>
        ) : sessions.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<Globe className="size-4" aria-hidden="true" />}
              title="No browser sessions recorded"
              description="Tell JARVIS Browser Copilot what site to open in Live Dock."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="border-b border-cd-line bg-cd-bg/60 font-mono text-3xs tracking-label text-cd-muted uppercase">
                <tr>
                  <th className="px-5 py-3">Site</th>
                  <th className="px-5 py-3">Provider</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3">Started</th>
                  <th className="px-5 py-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-cd-line text-sm">
                {sessions.map((s) => (
                  <tr key={s.id} className="hover:bg-cd-surface-2/60">
                    <td className="px-5 py-3.5 font-medium text-cd-text">
                      {s.site}
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-cd-muted">
                      {s.providerUsed || s.provider}
                    </td>
                    <td className="px-5 py-3.5">
                      <Badge dot tone={statusTone(s.status)}>
                        {s.status}
                      </Badge>
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-cd-muted">
                      {formatIstDateTime(s.startedAt) ?? s.startedAt}
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setActiveSessionId(s.id);
                            setLiveStatus(s.status);
                            setActiveTab("live");
                          }}
                        >
                          Inspect
                        </Button>
                        {ACTIVE_SESSION_STATUSES.has(s.status) ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void sendControl("kill", {}, s.id)}
                          >
                            <Square className="size-3" aria-hidden="true" />
                            <span>Stop</span>
                          </Button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => void handleDeleteSession(s.id)}
                          title="Delete session"
                          aria-label="Delete session"
                          className="rounded-md border border-cd-line p-1.5 text-cd-muted hover:border-cd-bad hover:text-cd-bad"
                        >
                          <Trash2 className="size-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
