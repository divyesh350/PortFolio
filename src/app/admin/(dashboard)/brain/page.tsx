/**
 * @file page.tsx
 * @description Server Component route for /admin/brain — Neural Sphere Workspace.
 *              Loads initial persona, memories, messages, profile, training artifact.
 *              Renders BrainPageClient (neural sphere + tabbed workspace).
 *
 * @responsibilities
 * - Verify admin session authentication (backed by Next.js proxy + action guard).
 * - Fetch initial dashboard payload, training artifact, and B2 status on the server.
 * - Render BrainPageClient with all initial data.
 *
 * @dependencies
 * - src/server/actions/jarvis.actions.ts: getBrainInitialDataAction
 * - src/components/admin/brain/brain-page-client.tsx: Client neural sphere workspace
 *
 * @usedBy
 * - Next.js App Router (/admin/brain)
 *
 * @author Divyesh
 * @created 2026-12-14
 */

import { Suspense } from "react";

import { getBrainInitialDataAction } from "@/server/actions/jarvis.actions";
import { BrainPageClient } from "@/components/admin/brain/brain-page-client";

export const metadata = {
  title: "JARVIS Brain | Admin Dashboard",
};

export default function AdminBrainPage() {
  return (
    <Suspense fallback={null}>
      <AdminBrainPageContent />
    </Suspense>
  );
}

async function AdminBrainPageContent() {
  const result = await getBrainInitialDataAction();

  if (!result.success || !result.data) {
    return (
      <div className="rounded-lg border border-red/40 bg-red/10 p-6 text-red">
        <h2 className="mb-2 font-display text-xl font-bold uppercase">
          Failed to load JARVIS Brain
        </h2>
        <p className="text-sm">
          {result.error || "An error occurred while initializing brain data."}
        </p>
      </div>
    );
  }

  const {
    activePersona,
    personaHistory,
    memories,
    messages,
    profile,
    trainingArtifact,
    b2Configured,
  } = result.data;

  return (
    <BrainPageClient
      initialActivePersona={activePersona}
      initialPersonaHistory={personaHistory}
      initialMemories={memories}
      initialMessages={messages}
      initialProfile={profile}
      initialTrainingArtifact={trainingArtifact}
      initialB2Configured={b2Configured}
    />
  );
}
