import { ExperienceManager } from "@/components/admin/experience-manager";

export default function AdminExperiencePage() {
  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-black uppercase">Experience</h1>
      <ExperienceManager />
    </div>
  );
}