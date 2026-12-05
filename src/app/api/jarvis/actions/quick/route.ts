/**
 * @file route.ts
 * @description Authenticated admin API route for one-click Web CommandChat ActionChips
 *              (`POST /api/jarvis/actions/quick`).
 *
 * @responsibilities
 * - Enforce admin session authentication cleanly inside the handler.
 * - Validate JSON payload size and shape before delegating to `executeQuickAction`.
 * - Return sanitized JSON error codes without exposing internal details.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - zod: z
 * - @/server/http/api-route: guardAdminSessionResponse, parseJsonBody
 * - @/server/jarvis/life-os/quick-action-service: executeQuickAction
 *
 * @usedBy
 * - src/components/admin/chat/CommandChatV9.tsx
 *
 * @author Divyesh
 * @created 2026-12-01
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  guardAdminSessionResponse,
  parseJsonBody,
} from "@/server/http/api-route";
import { executeQuickAction } from "@/server/jarvis/life-os/quick-action-service";

const quickActionEnvelopeSchema = z.record(z.string(), z.unknown());

export async function POST(req: NextRequest) {
  const unauthorized = await guardAdminSessionResponse();
  if (unauthorized) return unauthorized;

  const parsed = await parseJsonBody(req, quickActionEnvelopeSchema, 32 * 1024);
  if (!parsed.ok) return parsed.response;

  try {
    const result = await executeQuickAction(parsed.data);
    if (!result.ok) {
      return NextResponse.json(result, {
        status: result.error === "Task not found." ? 404 : 400,
      });
    }
    return NextResponse.json(result);
  } catch (err) {
    console.error("[POST /api/jarvis/actions/quick] Failed:", err);
    return NextResponse.json(
      {
        ok: false,
        statusLabel: "Failed to run quick action.",
        mutatedDomains: [],
        error: "Failed to run quick action.",
      },
      { status: 500 },
    );
  }
}
