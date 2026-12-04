/**
 * @file route.ts
 * @description Session controls: stop, pause, takeover, human done, LinkedIn confirmation, and submit approval.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import { approveProposal } from "@/server/jarvis/proposal-repository";
import { enqueueSessionCommand } from "@/server/jarvis/browser/session-service";
import { getPrisma } from "@/server/db/prisma";

const bodySchema = z.object({
  action: z.enum([
    "stop",
    "pause",
    "resume",
    "takeover",
    "human_done",
    "assist_done",
    "submit",
  ]),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await context.params;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid session action." },
      { status: 400 },
    );
  }
  try {
    if (parsed.data.action === "submit") {
      const session = await getPrisma().browserSession.findUnique({
        where: { id },
      });
      if (!session?.submitProposalId) {
        return NextResponse.json(
          { error: "Submit stays locked until the review card exists." },
          { status: 409 },
        );
      }
      const approved = await approveProposal(session.submitProposalId);
      if (!approved.ok) {
        return NextResponse.json({ error: approved.message }, { status: 409 });
      }
      return NextResponse.json({ ok: true });
    }
    await enqueueSessionCommand(id, parsed.data.action);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Session command failed." },
      { status: 400 },
    );
  }
}
