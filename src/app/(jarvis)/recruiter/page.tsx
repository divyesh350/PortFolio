"use client";
import { PageHeader } from "@/components/jarvis/spatial/workspace-page-header";
import { JarvisPageShell } from "@/components/jarvis/jarvis-hud-nav";
import { Badge } from "@/components/ui/badge";

import ChatPanel from "@/components/jarvis/recruiter/chat-panel";
import SnapshotPanel from "@/components/jarvis/recruiter/snapshot-panel";
import { useRecruiterWorkspace } from "@/components/jarvis/recruiter/use-recruiter-workspace";
export default function RecruiterPage() {
  const workspace = useRecruiterWorkspace();
  const {} = workspace;
  return (
    <JarvisPageShell className="flex flex-col">
      <PageHeader
        eyebrow="JARVIS · Public Firewall"
        title="Recruiter AI"
        description="Test how the public Recruiter assistant answers questions using only published CMS and public-safe resume data."
        actions={
          <Badge dot tone="ok">
            isPublic firewall active
          </Badge>
        }
      />

      <div className="grid flex-1 grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Grounding Snapshot */}
        <SnapshotPanel {...workspace} />

        {/* Chat Area */}
        <ChatPanel {...workspace} />
      </div>
    </JarvisPageShell>
  );
}
