import { BrowserLiveCallPanel } from "@/components/jarvis/voice/browser-live-call-panel";
import { Badge } from "@/components/ui/badge";
import { ShieldCheck } from "lucide-react";
import type { RecruiterWorkspace } from "./use-recruiter-workspace";
export default function SnapshotPanel({ profile }: RecruiterWorkspace) {
  return (
    <>
      {" "}
      <aside className="space-y-4 lg:col-span-4">
        <BrowserLiveCallPanel
          username="divyesh"
          title="Recruiter Browser Call"
        />
        <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md">
          <div className="mb-2 flex items-center gap-1.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
            <ShieldCheck className="size-3.5" aria-hidden="true" />
            <span>Public Grounding Context</span>
          </div>
          {!profile ? (
            <p className="font-mono text-xs text-cd-faint">
              Loading public profile…
            </p>
          ) : (
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between border-b border-cd-line pb-2">
                <span className="text-cd-muted">Active Resume</span>
                <Badge tone={profile.resume ? "ok" : "default"}>
                  {profile.resume ? "Indexed" : "None"}
                </Badge>
              </div>
              <div>
                <div className="mb-1 font-mono text-3xs text-cd-faint uppercase">
                  Published Projects ({profile.projects.length})
                </div>
                <ul className="space-y-1 text-cd-text-soft">
                  {profile.projects.slice(0, 4).map((p) => (
                    <li key={p.title} className="truncate">
                      · {p.title}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <div className="mb-1 font-mono text-3xs text-cd-faint uppercase">
                  Experience ({profile.experiences.length})
                </div>
                <ul className="space-y-1 text-cd-text-soft">
                  {profile.experiences.slice(0, 4).map((e) => (
                    <li key={`${e.role}-${e.company}`} className="truncate">
                      · {e.role} @ {e.company}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <div className="mb-1 font-mono text-3xs text-cd-faint uppercase">
                  Skill Groups ({profile.skills.length})
                </div>
                <div className="flex flex-wrap gap-1">
                  {profile.skills.map((s) => (
                    <Badge key={s.title}>{s.title}</Badge>
                  ))}
                </div>
              </div>
            </div>
          )}
        </section>
      </aside>
    </>
  );
}
