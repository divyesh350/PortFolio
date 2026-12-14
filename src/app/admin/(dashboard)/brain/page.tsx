/**
 * @file page.tsx
 * @description Server Component route for /admin/brain — Neural Sphere Workspace.
 *              Loads initial persona, memories, messages, profile, training artifact.
 *              Renders BrainPageClient (neural sphere + tabbed workspace).
 *
 * @responsibilities
 * - Verify admin session authentication (backed by Next.js proxy + action guard).
 * - Fetch initial dashboard payload + extended knowledge/rules/artifact on the server.
 * - Render BrainPageClient with all initial data.
 *
 * @dependencies
 * - src/server/actions/jarvis.actions.ts: getBrainInitialDataAction
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/persona-rules-repository.ts: listPersonaRules
 * - src/server/jarvis/storage/b2-client.ts: isB2Configured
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
import { getPrisma } from "@/server/db/prisma";
import { isB2Configured } from "@/server/jarvis/storage/b2-client";
import { BrainPageClient } from "@/components/admin/brain/brain-page-client";
import type { SerializedTrainingArtifact } from "@/components/admin/brain/training-vault-card";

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

  const { activePersona, personaHistory, memories, messages, profile } =
    result.data;

  const prisma = getPrisma();
  const [latestArtifact, b2Configured] = await Promise.all([
    prisma.trainingArtifact
      .findFirst({
        where: { isLatest: true },
        orderBy: { version: "desc" },
      })
      .catch(() => null),
    isB2Configured().catch(() => false),
  ]);

  // Note: BrainPageClient fetches fresh data in tabs, but we pass initial data for SSR
  const initialTrainingArtifact: SerializedTrainingArtifact | null =
    latestArtifact
      ? {
          id: latestArtifact.id,
          version: latestArtifact.version,
          dossierB2Key: latestArtifact.dossierB2Key,
          sftB2Key: latestArtifact.sftB2Key,
          dpoB2Key: latestArtifact.dpoB2Key,
          dossierTokenCount: latestArtifact.dossierTokenCount,
          sftExampleCount: latestArtifact.sftExampleCount,
          dpoPairCount: latestArtifact.dpoPairCount,
          dossierText: latestArtifact.dossierText,
          createdAt: latestArtifact.createdAt.toISOString(),
        }
      : null;

  return (
    <BrainPageClient
      initialActivePersona={activePersona}
      initialPersonaHistory={personaHistory}
      initialMemories={memories}
      initialMessages={messages}
      initialProfile={profile}
      initialTrainingArtifact={initialTrainingArtifact}
      initialB2Configured={b2Configured}
    />
  );
}
