import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { listAllExperiences } from "@/server/repositories/experience.repository";
import {
  listAllMarqueeRows,
  listAllSkillGroups,
} from "@/server/repositories/skill.repository";
import { listAllProjects } from "@/server/repositories/project.repository";

export default async function AdminOverviewPage() {
  let projectCount = 0;
  let publishedProjects = 0;
  let groupCount = 0;
  let rowCount = 0;
  let experienceCount = 0;
  let publishedExperiences = 0;
  let dbAvailable = true;

  try {
    const [projects, experiences, groups, rows] = await Promise.all([
      listAllProjects(),
      listAllExperiences(),
      listAllSkillGroups(),
      listAllMarqueeRows(),
    ]);

    projectCount = projects.length;
    publishedProjects = projects.filter((project) => project.isPublished).length;
    experienceCount = experiences.length;
    publishedExperiences = experiences.filter(
      (entry) => entry.isPublished,
    ).length;
    groupCount = groups.length;
    rowCount = rows.length;
  } catch {
    dbAvailable = false;
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-3xl font-black uppercase">Overview</h1>
        {!dbAvailable ? (
          <p className="mt-2 text-sm text-red">
            Database is not reachable. Check Neon `DATABASE_URL` in Vercel / `.env`.
          </p>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
        <Card>
          <p className="text-sm text-mute">Projects</p>
          <p className="mt-1 font-display text-3xl font-black">{projectCount}</p>
          <p className="text-xs text-mute">{publishedProjects} published</p>
        </Card>
        <Card>
          <p className="text-sm text-mute">Experience</p>
          <p className="mt-1 font-display text-3xl font-black">{experienceCount}</p>
          <p className="text-xs text-mute">{publishedExperiences} published</p>
        </Card>
        <Card>
          <p className="text-sm text-mute">Skill groups</p>
          <p className="mt-1 font-display text-3xl font-black">{groupCount}</p>
        </Card>
        <Card>
          <p className="text-sm text-mute">Marquee rows</p>
          <p className="mt-1 font-display text-3xl font-black">{rowCount}</p>
        </Card>
        <Card>
          <p className="text-sm text-mute">Deployment</p>
          <p className="mt-1 text-sm text-ink-body">Vercel + Neon PostgreSQL</p>
        </Card>
      </div>

      <div className="flex flex-wrap gap-3">
        <Button asChild variant="primary">
          <Link href="/admin/projects">Manage projects</Link>
        </Button>
        <Button asChild>
          <Link href="/admin/experience">Manage experience</Link>
        </Button>
        <Button asChild>
          <Link href="/admin/skills">Manage skills</Link>
        </Button>
        <Button asChild variant="ghost">
          <Link href="/">View live site</Link>
        </Button>
      </div>
    </div>
  );
}