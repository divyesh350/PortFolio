/**
 * @file route.ts
 * @description Local MacBook Stagehand Runner status & proof upload endpoint
 *              (`POST /api/jarvis/jobs/runner/[id]/report`).
 *              Authenticates via `Authorization: Bearer <JOB_RUNNER_TOKEN>`, persists
 *              submission status, notes, confirmation ID, and compressed JPEG screenshot,
 *              and notifies Divyesh on Telegram upon `applied_auto` or `needs_attention`.
 *
 * @responsibilities
 * - Enforce `verifyJobRunnerBearerToken`.
 * - Validate status transition (`applying` | `applied_auto` | `needs_attention` | `failed`) and thumbnail size.
 * - Update `JobApplication` (`status: "applied"` + `submittedAt` on `applied_auto`).
 * - Send Telegram confirmation when auto-submission completes or pauses on CAPTCHA/login.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - zod: Strict payload validation
 * - src/server/db/prisma: getPrisma
 * - src/server/jarvis/jobs/runner-token-service.ts: verifyJobRunnerBearerToken
 * - src/server/jarvis/provider-secret-service.ts: resolveTelegramSecret
 * - src/server/jarvis/telegram-service.ts: sendTelegramMessage
 *
 * @usedBy
 * - scripts/job-runner/src/runner-client.ts
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getPrisma } from "@/server/db/prisma";
import { buildRunnerAlertCard } from "@/server/jarvis/formatters/telegram-templates";
import { verifyJobRunnerBearerToken } from "@/server/jarvis/jobs/runner-token-service";
import { resolveTelegramSecret } from "@/server/jarvis/provider-secret-service";
import {
  buildJobProofB2Key,
  isB2Configured,
  uploadB2Object,
  type B2OperationDeps,
} from "@/server/jarvis/storage/b2-client";
import { sendTelegramMessage } from "@/server/jarvis/telegram-service";
import { getJarvisSettings } from "@/server/jarvis/voice-settings-repository";

const reportSchema = z.object({
  applyStatus: z.enum([
    "applying",
    "applied_auto",
    "needs_attention",
    "failed",
  ]),
  applyNotes: z.string().trim().max(1000).optional(),
  confirmationId: z.string().trim().max(240).optional(),
  proofScreenshotBase64: z.string().max(260000).optional(),
});

/**
 * Decodes incoming runner proof JPEG and uploads to Backblaze B2 when configured,
 * returning `{ proofB2Key, proofScreenshotBase64: null }` to keep Neon lean,
 * or falling back to Neon `proofScreenshotBase64` when B2 is unconfigured.
 */
export async function prepareJobProofPersistence(
  jobId: string,
  rawBase64?: string | null,
  b2Deps?: B2OperationDeps,
): Promise<{
  proofB2Key: string | null;
  proofScreenshotBase64: string | null;
} | null> {
  if (!rawBase64?.trim()) return null;
  const cleanBase64 = rawBase64
    .trim()
    .replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/i, "");
  if (!cleanBase64) return null;

  const configured = await isB2Configured(b2Deps);
  if (configured) {
    const buffer = Buffer.from(cleanBase64, "base64");
    if (buffer.byteLength > 0) {
      const key = buildJobProofB2Key(jobId);
      await uploadB2Object(
        {
          key,
          body: buffer,
          contentType: "image/jpeg",
        },
        b2Deps,
      );
      return {
        proofB2Key: key,
        proofScreenshotBase64: null,
      };
    }
  }

  return {
    proofB2Key: null,
    proofScreenshotBase64: cleanBase64,
  };
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const authorized = await verifyJobRunnerBearerToken(
    req.headers.get("authorization"),
  );
  if (!authorized) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  if (!id) {
    return NextResponse.json({ error: "Job ID is required." }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const parsed = reportSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid runner report." },
      { status: 400 },
    );
  }

  try {
    const prisma = getPrisma();
    const existing = await prisma.jobApplication.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json(
        { error: "Job application not found." },
        { status: 404 },
      );
    }

    const { applyStatus, applyNotes, confirmationId, proofScreenshotBase64 } =
      parsed.data;

    const noteParts = [
      applyNotes,
      confirmationId ? `Ref: ${confirmationId}` : "",
    ]
      .filter(Boolean)
      .join(" | ");

    const proofData = await prepareJobProofPersistence(
      id,
      proofScreenshotBase64,
    );

    const now = new Date();
    const updated = await prisma.jobApplication.update({
      where: { id },
      data: {
        applyStatus,
        ...(noteParts ? { applyNotes: noteParts } : {}),
        ...(proofData
          ? {
              proofB2Key: proofData.proofB2Key,
              proofScreenshotBase64: proofData.proofScreenshotBase64,
            }
          : {}),
        ...(applyStatus === "applied_auto"
          ? {
              status: "applied",
              appliedAt: existing.appliedAt ?? now,
              submittedAt: now,
            }
          : {}),
      },
    });

    if (applyStatus === "applied_auto" || applyStatus === "needs_attention") {
      const [chatId, settings] = await Promise.all([
        resolveTelegramSecret("telegram_chat").catch(() => null),
        getJarvisSettings().catch(() => null),
      ]);
      if (chatId) {
        const msg = buildRunnerAlertCard({
          status: applyStatus,
          role: updated.role,
          company: updated.company,
          confirmationId,
          notes: noteParts || null,
          assistantName: settings?.assistantName,
        });
        await sendTelegramMessage(chatId, msg).catch(() => {});
      }
    }

    return NextResponse.json({
      success: true,
      job: {
        id: updated.id,
        status: updated.status,
        applyStatus: updated.applyStatus,
        submittedAt: updated.submittedAt,
      },
    });
  } catch (err) {
    console.error("[POST /api/jarvis/jobs/runner/[id]/report] Failed:", err);
    return NextResponse.json(
      { error: "Failed to persist runner report." },
      { status: 500 },
    );
  }
}
