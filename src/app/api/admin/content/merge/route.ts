/**
 * @file route.ts
 * @description Admin API endpoint to merge duplicate `Project` or `Experience` CMS records
 *              transactionally while preserving URLs, tech stacks, and highlights.
 *
 * @responsibilities
 * - Enforce admin session auth.
 * - Validate `{ entityType, keepId, removeId }` via Zod.
 * - Execute `mergeDuplicateContentRecords` and refresh public portfolio tags.
 *
 * @dependencies
 * - next/server: NextResponse
 * - zod: z
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/content-integrity: mergeDuplicateContentRecords
 *
 * @usedBy
 * - Content duplicate merge dialog and Resume sync merge flow
 *
 * @author Divyesh
 * @created 2026-12-02
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import { mergeDuplicateContentRecords } from "@/server/jarvis/content-integrity";

const mergeContentSchema = z.object({
  entityType: z.enum(["project", "experience"]),
  keepId: z.string().trim().min(1),
  removeId: z.string().trim().min(1),
});

export async function POST(request: Request) {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = mergeContentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid merge request." },
      { status: 400 },
    );
  }

  try {
    const result = await mergeDuplicateContentRecords(parsed.data);
    return NextResponse.json(result);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to merge records.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
