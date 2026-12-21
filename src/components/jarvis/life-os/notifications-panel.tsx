import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ExternalLink } from "lucide-react";
import type { LifeOsWorkspace } from "./use-life-os-workspace";
export default function NotificationsPanel({
  notifications,
  dismissNotification,
}: LifeOsWorkspace) {
  return (
    <>
      <div className="space-y-4">
        {notifications.length === 0 ? (
          <EmptyState
            title="No notifications"
            description="Notifications will appear here from system events and AI activities."
          />
        ) : (
          <div className="divide-y divide-cd-line overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
            {notifications.map((n) => (
              <div
                key={n.id}
                className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-cd-text">
                      {n.title}
                    </span>
                    <Badge
                      tone={
                        n.priority === "high"
                          ? "bad"
                          : n.priority === "low"
                            ? "default"
                            : "signal"
                      }
                    >
                      {n.priority}
                    </Badge>
                    <Badge tone="default" className="font-mono text-3xs">
                      {n.kind}
                    </Badge>
                  </div>
                  <p className="text-xs text-cd-muted">{n.body}</p>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-3xs text-cd-muted">
                    <span>
                      {n.sourceType
                        ? `${n.sourceType}:${n.sourceId}`
                        : "System"}
                    </span>
                    {n.webReadAt ? (
                      <span>Read</span>
                    ) : (
                      <span className="text-cd-signal">Unread</span>
                    )}
                    {n.webDismissedAt && <span>Dismissed</span>}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {!n.webDismissedAt && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => dismissNotification(n.id)}
                    >
                      Dismiss
                    </Button>
                  )}
                  {n.actionHref && (
                    <a
                      href={n.actionHref}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <Button variant="ghost" size="sm">
                        <ExternalLink className="size-3.5" />
                      </Button>
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
