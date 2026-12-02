/**
 * @file page.tsx
 * @description Server Component route for /admin/brain. Loads initial persona version history,
 *              knowledge memory embeddings (including v5 source & isPublic firewall metadata),
 *              learned PersonaRule entries, and recent chat history.
 *
 * @responsibilities
 * - Verify admin session authentication (backed by Next.js proxy + action guard).
 * - Fetch initial dashboard payload + extended v5 knowledge/rules on the server.
 * - Render BrainDashboard client container safely.
 *
 * @dependencies
 * - src/server/actions/jarvis.actions.ts: getBrainInitialDataAction
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/persona-rules-repository.ts: listPersonaRules
 * - src/components/admin/brain/brain-dashboard.tsx: Client dashboard
 *
 * @usedBy
 * - Next.js App Router (/admin/brain)
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { Suspense } from "react";

import { getBrainInitialDataAction } from "@/server/actions/jarvis.actions";
import { getPrisma } from "@/server/db/prisma";
import { listPersonaRules } from "@/server/jarvis/persona-rules-repository";
import { isB2Configured } from "@/server/jarvis/storage/b2-client";
import { BrainDashboard } from "@/components/admin/brain/brain-dashboard";
import type { SerializedTrainingArtifact } from "@/components/admin/brain/training-vault-card";
import type {
  BrainKnowledgeEntry,
  BrainPersonaRuleEntry,
} from "@/components/admin/brain/knowledge-uploader";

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

  const prisma = getPrisma();
  const [extendedRows, ruleRows, latestArtifact, b2Configured] =
    await Promise.all([
      prisma.knowledgeEmbedding
        .findMany({
          orderBy: { createdAt: "desc" },
          take: 150,
          select: {
            id: true,
            title: true,
            content: true,
            category: true,
            sourceType: true,
            sourceRef: true,
            isPublic: true,
            isActive: true,
            supersededById: true,
            createdAt: true,
          },
        })
        .catch(() => []),
      listPersonaRules().catch(() => []),
      prisma.trainingArtifact
        .findFirst({
          where: { isLatest: true },
          orderBy: { version: "desc" },
        })
        .catch(() => null),
      isB2Configured().catch(() => false),
    ]);

  const initialBrainEntries: BrainKnowledgeEntry[] = extendedRows.map(
    (row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
    }),
  );

  const initialRules: BrainPersonaRuleEntry[] = ruleRows.map((r) => ({
    ...r,
    createdAt: r.createdAt.toISOString(),
  }));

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
    <BrainDashboard
      initialActivePersona={activePersona}
      initialPersonaHistory={personaHistory}
      initialMemories={memories}
      initialMessages={messages}
      initialProfile={profile}
      initialBrainEntries={initialBrainEntries}
      initialRules={initialRules}
      initialTrainingArtifact={initialTrainingArtifact}
      initialB2Configured={b2Configured}
    />
  );
}
