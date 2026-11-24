import { PageHeader } from "@/components/admin/page-header";
import { SkillsManager } from "@/components/admin/skills-manager";

export default function AdminSkillsPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="PORTFOLIO CMS"
        title="Skills & Marquee Streams"
        description="Organize technical competencies by domain and configure kinetic marquee ribbon rows."
      />
      <SkillsManager />
    </div>
  );
}