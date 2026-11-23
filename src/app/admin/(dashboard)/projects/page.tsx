import { ProjectsManager } from "@/components/admin/projects-manager";

export default function AdminProjectsPage() {
  return (
    <div className="space-y-4">
      <h1 className="font-display text-3xl font-black uppercase">Projects</h1>
      <ProjectsManager />
    </div>
  );
}