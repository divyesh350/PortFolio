/**
 * @file route.ts
 * @description Session controls: stop, pause, takeover, human done, LinkedIn confirmation, and submit approval.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import { requireAdminSession } from "@/server/auth/session";
import { approveProposal } from "@/server/jarvis/proposal-repository";
import { enqueueSessionCommand } from "@/server/jarvis/browser/session-service";
import { getPrisma } from "@/server/db/prisma";

const bodySchema = z.object({
  action: z.enum([
    "stop",
    "kill",
    "pause",
    "resume",
    "takeover",
    "human_done",
    "assist_done",
    "submit",
    "approve_submit",
    "save_to_obsidian",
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
    const fastApiBase = getFastApiBaseUrl();
    if (fastApiBase) {
      const token = req.cookies.get("portfolio_admin_session")?.value;
      const upstream = await fetch(
        `${fastApiBase}/api/jarvis/browser/sessions/${encodeURIComponent(id)}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { cookie: `portfolio_admin_session=${token}` } : {}),
          },
          body: JSON.stringify(parsed.data),
          cache: "no-store",
        },
      );
      const data = await upstream.json().catch(() => ({}));
      return NextResponse.json(data, { status: upstream.status });
    }

    const action =
      parsed.data.action === "approve_submit"
        ? "submit"
        : parsed.data.action === "kill"
          ? "stop"
          : parsed.data.action;

    if (action === "submit") {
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
    if (action === "save_to_obsidian") {
      return NextResponse.json({ ok: true, skippedInNextOnlyMode: true });
    }
    await enqueueSessionCommand(id, action);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Session command failed." },
      { status: 400 },
    );
  }
}
