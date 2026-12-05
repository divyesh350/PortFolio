/**
 * @file route.ts
 * @description Admin feedback endpoint (/api/admin/feedback) for Layer 3 continual adaptation.
 *              Stores explicit thumbs-up / thumbs-down + correction notes per specialist agent
 *              and invalidates the agent's Redis correction hot cache.
 *
 * @responsibilities
 * - Authenticate admin session via requireAdminSession().
 * - Validate rating (`1 | -1`), `agentName`, `messageId`, and optional `correction`.
 * - Persist `AgentFeedback` row and invalidate Redis cache cleanly.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - zod: Payload validation
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/feedback-service.ts: submitAgentFeedback, VALID_FEEDBACK_AGENTS
 *
 * @usedBy
 * - src/components/admin/jarvis/command-chat.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import { getPrisma } from "@/server/db/prisma";
import { recordTurnFailure } from "@/server/jarvis/training/failures-service";
import {
  submitAgentFeedback,
  VALID_FEEDBACK_AGENTS,
} from "@/server/jarvis/feedback-service";

const feedbackSchema = z.object({
  messageId: z.string().trim().min(1),
  agentName: z.enum(VALID_FEEDBACK_AGENTS),
  rating: z.union([z.literal(1), z.literal(-1)]),
  correction: z.string().trim().max(600).nullable().optional(),
});

export async function POST(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = feedbackSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid feedback payload.",
      },
      { status: 400 },
    );
  }

  try {
    const saved = await submitAgentFeedback(parsed.data);
    if (parsed.data.rating === -1) {
      let msgContent = "";
      let prevUserInput = `Message ${parsed.data.messageId}`;
      try {
        const prisma = getPrisma();
        const msg = await prisma.jarvisMessage.findUnique({
          where: { id: parsed.data.messageId },
        });
        if (msg) {
          msgContent = msg.content;
          const prev = await prisma.jarvisMessage.findFirst({
            where: { role: "user", createdAt: { lt: msg.createdAt } },
            orderBy: { createdAt: "desc" },
          });
          if (prev) prevUserInput = prev.content;
        }
      } catch {
        // Fallback when lookup isn't available
      }
      await recordTurnFailure({
        channel: "web",
        userInput: prevUserInput,
        assistantReply: msgContent || null,
        agentName: parsed.data.agentName,
        errorKind: "user_thumbs_down",
        rating: -1,
        correction: parsed.data.correction ?? null,
      });
    }
    return NextResponse.json({
      success: true,
      feedback: {
        id: saved.id,
        messageId: saved.messageId,
        agentName: saved.agentName,
        rating: saved.rating,
        correction: saved.correction,
      },
    });
  } catch (err) {
    console.error("[POST /api/admin/feedback] Failed:", err);
    return NextResponse.json(
      { error: "Failed to persist feedback." },
      { status: 500 },
    );
  }
}
