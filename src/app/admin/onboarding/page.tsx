/**
 * @file page.tsx
 * @description 3-step AI-guided onboarding wizard page for first-time authorized users.
 */

import { redirect } from "next/navigation";
import { OnboardingWizard } from "@/components/admin/OnboardingWizard";
import { getSessionForAppRender } from "@/server/auth/session";

export default async function AdminOnboardingPage() {
  const session = await getSessionForAppRender();

  if (!session) {
    redirect("/admin/login");
  }

  const firstName = session.name.split(" ")[0] || session.email;

  return (
    <div className="admin-command-deck min-h-svh bg-bg px-4 py-10 text-ink sm:px-6">
      <OnboardingWizard firstName={firstName} email={session.email} />
    </div>
  );
}
