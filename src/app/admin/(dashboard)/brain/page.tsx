/**
 * @file page.tsx
 * @description Server Component route for /admin/brain. Loads initial persona version history,
 *              knowledge memory embeddings, and recent chat history to render the JARVIS Brain dashboard.
 *
 * @responsibilities
 * - Verify admin session authentication (backed by Next.js proxy + action guard).
 * - Fetch initial dashboard payload on the server.
 * - Render BrainDashboard client container.
 *
 * @dependencies
 * - src/server/actions/jarvis.actions.ts: getBrainInitialDataAction
 * - src/components/admin/brain/brain-dashboard.tsx: Client dashboard
 *
 * @usedBy
 * - Next.js App Router (/admin/brain)
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { getBrainInitialDataAction } from "@/server/actions/jarvis.actions";
import { BrainDashboard } from "@/components/admin/brain/brain-dashboard";

export const metadata = {
  title: "JARVIS Brain | Admin Dashboard",
};

export default async function AdminBrainPage() {
  const result = await getBrainInitialDataAction();

  if (!result.success || !result.data) {
    return (
      <div className="rounded-lg border border-red/40 bg-red/10 p-6 text-red">
        <h2 className="font-display text-xl font-bold uppercase mb-2">
          Failed to load JARVIS Brain
        </h2>
        <p className="text-sm">
          {result.error || "An error occurred while initializing brain data."}
        </p>
      </div>
    );
  }

  const { activePersona, personaHistory, memories, messages, profile } =
    result.data;

  return (
    <BrainDashboard
      initialActivePersona={activePersona}
      initialPersonaHistory={personaHistory}
      initialMemories={memories}
      initialMessages={messages}
      initialProfile={profile}
    />
  );
}
