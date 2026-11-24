import { PageHeader } from "@/components/admin/page-header";
import { ExperienceManager } from "@/components/admin/experience-manager";

export default function AdminExperiencePage() {
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="PORTFOLIO CMS"
        title="Experience Ledger"
        description="Chronicle professional positions, companies, achievements, and technology stacks."
      />
      <ExperienceManager />
    </div>
  );
}