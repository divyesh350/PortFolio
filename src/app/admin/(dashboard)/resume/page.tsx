/**
 * @file page.tsx
 * @description Server Component route for /admin/resume.
 *              Loads stored ResumeDocument versions and computes live portfolio CMS diff.
 *
 * @responsibilities
 * - Enforce admin authentication via requireAdminSession().
 * - Fetch ResumeDocument metadata safely (excluding raw binary PDF bytes).
 * - Compute diff for active/latest resume and render ResumeManager.
 *
 * @dependencies
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/resume/resume-service.ts: computeResumePortfolioDiff, resumeExtractSchema
 * - src/components/admin/resume/resume-manager.tsx: ResumeManager
 *
 * @usedBy
 * - Next.js App Router (/admin/resume)
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { requireAdminSession } from "@/server/auth/session";
import { fetchFastApiJson, getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import { getPrisma } from "@/server/db/prisma";
import {
  computeResumePortfolioDiff,
  resumeExtractSchema,
} from "@/server/jarvis/resume/resume-service";
import {
  ResumeManager,
  type ResumeVersionSummary,
} from "@/components/admin/resume/resume-manager";

export const metadata = {
  title: "Resume & Portfolio Sync | Admin Dashboard",
};

export default async function AdminResumePage() {
  await requireAdminSession();

  if (getFastApiBaseUrl()) {
    const remote = await fetchFastApiJson<{
      versions: ResumeVersionSummary[];
      selectedResume: { id: string } | null;
      diff: Awaited<ReturnType<typeof computeResumePortfolioDiff>> | null;
    }>("/api/admin/resume");
    return (
      <ResumeManager
        initialVersions={remote.versions}
        initialSelectedId={remote.selectedResume?.id ?? null}
        initialDiff={remote.diff}
      />
    );
  }

  const prisma = getPrisma();
  const rows = await prisma.resumeDocument.findMany({
    orderBy: { version: "desc" },
    select: {
      id: true,
      version: true,
      fileName: true,
      mimeType: true,
      fileSize: true,
      summaryText: true,
      parsedJson: true,
      isActive: true,
      createdAt: true,
    },
  });

  const target = rows.find((r) => r.isActive) ?? rows[0] ?? null;
  let diff = null;
  if (target) {
    const parsed = resumeExtractSchema.safeParse(target.parsedJson);
    if (parsed.success) {
      diff = await computeResumePortfolioDiff(parsed.data);
    }
  }

  const versions: ResumeVersionSummary[] = rows.map((r) => ({
    id: r.id,
    version: r.version,
    fileName: r.fileName,
    mimeType: r.mimeType,
    fileSize: r.fileSize,
    summaryText: r.summaryText,
    isActive: r.isActive,
    createdAt: r.createdAt.toISOString(),
  }));

  return (
    <ResumeManager
      initialVersions={versions}
      initialSelectedId={target?.id ?? null}
      initialDiff={diff}
    />
  );
}
