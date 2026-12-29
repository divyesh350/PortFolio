"use client";
import { PageHeader } from "@/components/jarvis/spatial/workspace-page-header";
import {
  JarvisPageShell,
  JarvisStatusBanner,
} from "@/components/jarvis/jarvis-hud-nav";
import { Button } from "@/components/ui/button";
import { StatStrip } from "@/components/ui/stat-strip";
import { Plus } from "lucide-react";
import Link from "next/link";

import CatalogPanel from "@/components/jarvis/skills/catalog-panel";
import EditSkillPanel from "@/components/jarvis/skills/edit-skill-panel";
import { useSkillsWorkspace } from "@/components/jarvis/skills/use-skills-workspace";
export default function SkillsPage() {
  const workspace = useSkillsWorkspace();
  const { setEditingSkill, resetForm, setShowForm, notice, setNotice, stats } =
    workspace;
  return (
    <JarvisPageShell>
      <PageHeader
        eyebrow="JARVIS · Automation"
        title="Skills Deck"
        description="Define reusable JARVIS skills backed by Obsidian instructions and trigger live runs."
        actions={
          <Button
            variant="primary"
            onClick={() => {
              setEditingSkill(null);
              resetForm();
              setShowForm(true);
            }}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            <span>Add Skill</span>
          </Button>
        }
      />

      <JarvisStatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      <StatStrip items={stats} className="mb-6" />

      <CatalogPanel {...workspace} />

      <div className="mt-4 flex justify-end">
        <Link
          href="/today"
          className="font-mono text-3xs text-cd-muted uppercase no-underline hover:text-cd-text"
        >
          Watch live runs on Today Neural Core
        </Link>
      </div>

      <EditSkillPanel {...workspace} />
    </JarvisPageShell>
  );
}
