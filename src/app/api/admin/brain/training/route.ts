/**
 * @file route.ts
 * @description Self-Training Vault metadata & manual recompile API (/api/admin/brain/training).
 *
 * @responsibilities
 * - GET: Return latest compiled `TrainingArtifact` metadata & B2 availability for /admin/brain.
 * - POST: Dispatch `self_trainer` (`jarvis/training.compile` via execution-router) to compile
 *   a new snapshot of `jarvis-master-dossier.md`, SFT `.jsonl`, and DPO `.jsonl`.
 *
 * @dependencies
 * - next/server: NextResponse
 * - src/server/auth/session: requireAdminSession
 * - src/server/db/prisma: getPrisma
 * - src/server/jarvis/jobs/execution-router: dispatchJarvisJob
 * - src/server/jarvis/storage/b2-client: isB2Configured
 *
 * @usedBy
 * - src/components/admin/brain/training-vault-card.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { getPrisma } from "@/server/db/prisma";
import { dispatchJarvisJob } from "@/server/jarvis/jobs/execution-router";
import { isB2Configured } from "@/server/jarvis/storage/b2-client";

export const maxDuration = 60;

async function loadLatestTrainingArtifact() {
  const prisma = getPrisma();
  const latest =
    (await prisma.trainingArtifact
      .findFirst({
        where: { isLatest: true },
        orderBy: { version: "desc" },
      })
      .catch(() => null)) ??
    (await prisma.trainingArtifact
      .findFirst({
        orderBy: { version: "desc" },
      })
      .catch(() => null));

  return latest
    ? {
        id: latest.id,
        version: latest.version,
        dossierB2Key: latest.dossierB2Key,
        sftB2Key: latest.sftB2Key,
        dpoB2Key: latest.dpoB2Key,
        dossierTokenCount: latest.dossierTokenCount,
        sftExampleCount: latest.sftExampleCount,
        dpoPairCount: latest.dpoPairCount,
        dossierText: latest.dossierText,
        createdAt: latest.createdAt.toISOString(),
      }
    : null;
}

export async function GET() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const [artifact, b2Configured] = await Promise.all([
      loadLatestTrainingArtifact(),
      isB2Configured().catch(() => false),
    ]);
    return NextResponse.json({ artifact, b2Configured });
  } catch (err) {
    console.error("[GET /api/admin/brain/training] Failed:", err);
    return NextResponse.json(
      { error: "Failed to load Self-Training Vault metadata." },
      { status: 500 },
    );
  }
}

export async function POST() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const dispatch = await dispatchJarvisJob("self_trainer", {
      triggerSource: "manual",
      forceRun: true,
      nowIso: new Date().toISOString(),
    });
    const [artifact, b2Configured] = await Promise.all([
      loadLatestTrainingArtifact(),
      isB2Configured().catch(() => false),
    ]);

    return NextResponse.json({
      success: true,
      engine: dispatch.engine,
      failoverReason: dispatch.failoverReason,
      eventIds: dispatch.eventIds ?? [],
      artifact,
      b2Configured,
    });
  } catch (err) {
    console.error("[POST /api/admin/brain/training] Failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to trigger Self-Training Compiler.",
      },
      { status: 500 },
    );
  }
}
