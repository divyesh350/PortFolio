/**
 * @file route.ts
 * @description Universal idempotent approval decision endpoint (`POST /api/jarvis/approvals/{id}/decide`).
 *              Proxies to FastAPI (`FASTAPI_INTERNAL_URL`) when configured; falls back to
 *              Next.js `proposal-repository` in standalone TypeScript mode.
 *
 * @author Divyesh
 * @created 2026-12-09
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import { requireAdminSession } from "@/server/auth/session";
import {
  approveProposal,
  mapProposalToDomains,
  rejectProposal,
} from "@/server/jarvis/proposal-repository";

const SESSION_COOKIE = "portfolio_admin_session";

const decideSchema = z.object({
  decision: z.enum(["approve", "reject", "modify"]),
  modifiedPayload: z.record(z.string(), z.unknown()).optional(),
  channel: z.string().max(32).optional(),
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
  const body = await req.json().catch(() => null);
  const parsed = decideSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid decision payload." },
      { status: 400 },
    );
  }

  const fastApiBase = getFastApiBaseUrl();
  if (fastApiBase) {
    const token = req.cookies.get(SESSION_COOKIE)?.value;
    try {
      const upstream = await fetch(
        `${fastApiBase}/api/jarvis/approvals/${encodeURIComponent(id)}/decide`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { cookie: `${SESSION_COOKIE}=${token}` } : {}),
          },
          body: JSON.stringify(parsed.data),
          cache: "no-store",
        },
      );
      const data = await upstream.json().catch(() => ({}));
      return NextResponse.json(data, { status: upstream.status });
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error
              ? err.message
              : "Unable to reach FastAPI approval engine.",
        },
        { status: 503 },
      );
    }
  }

  // Minimal TypeScript fallback when FASTAPI_INTERNAL_URL is unset
  if (parsed.data.decision === "reject") {
    const res = await rejectProposal(id);
    if (!res.ok) {
      return NextResponse.json({ error: res.message }, { status: 400 });
    }
    return NextResponse.json({
      ok: true,
      success: true,
      deduped: false,
      alreadyResolved: false,
      proposal: { id, status: "rejected" },
      mutatedDomains: ["proposals"],
    });
  }

  const res = await approveProposal(id);
  if (!res.ok) {
    return NextResponse.json({ error: res.message }, { status: 400 });
  }
  const payloadObj =
    res.proposal?.payload &&
    typeof res.proposal.payload === "object" &&
    !Array.isArray(res.proposal.payload)
      ? (res.proposal.payload as Record<string, unknown>)
      : null;
  const mutatedDomains = res.proposal
    ? mapProposalToDomains(res.proposal.kind, payloadObj)
    : [];
  return NextResponse.json({
    ok: true,
    success: true,
    deduped: false,
    alreadyResolved: false,
    proposal: res.proposal,
    mutatedDomains: [...mutatedDomains, "proposals"],
  });
}
