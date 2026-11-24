import { PageHeader } from "@/components/admin/page-header";
import { ProjectsManager } from "@/components/admin/projects-manager";

export default function AdminProjectsPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="SITE"
        title="Projects"
        description="Curate featured case studies, technology badges, live demonstrations, and display ordering."
      />
      <ProjectsManager />
    </div>
  );
}
