import { SkillsManager } from "@/components/admin/skills-manager";

export default function AdminSkillsPage() {
  return (
    <div className="space-y-4">
      <h1 className="font-display text-3xl font-black uppercase">Skills</h1>
      <SkillsManager />
    </div>
  );
}