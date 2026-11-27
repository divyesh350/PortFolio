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
import { verifyJobRunnerBearerToken } from "@/server/jarvis/jobs/runner-token-service";
import { resolveTelegramSecret } from "@/server/jarvis/provider-secret-service";
import { sendTelegramMessage } from "@/server/jarvis/telegram-service";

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

    const now = new Date();
    const updated = await prisma.jobApplication.update({
      where: { id },
      data: {
        applyStatus,
        ...(noteParts ? { applyNotes: noteParts } : {}),
        ...(proofScreenshotBase64 ? { proofScreenshotBase64 } : {}),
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
      const chatId = await resolveTelegramSecret("telegram_chat").catch(
        () => null,
      );
      if (chatId) {
        const msg =
          applyStatus === "applied_auto"
            ? `✅ Applied via Local Runner: ${updated.role} at ${updated.company}${confirmationId ? ` (${confirmationId})` : ""}`
            : `⏸️ Runner needs attention for ${updated.role} at ${updated.company}: ${noteParts || "CAPTCHA / login gate detected; review tab in Chrome."}`;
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
