/**
 * @file route.ts
 * @description Cross-surface approval sync SSE stream (`GET /api/jarvis/approvals/stream`).
 *              Proxies FastAPI Redis pub/sub SSE when `FASTAPI_INTERNAL_URL` is configured,
 *              or serves a lightweight keepalive SSE stream in standalone TS mode.
 *
 * @author Divyesh
 * @created 2026-12-09
 */

import type { NextRequest } from "next/server";
import { getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import { requireAdminSession } from "@/server/auth/session";

const SESSION_COOKIE = "portfolio_admin_session";

export async function GET(req: NextRequest): Promise<Response> {
  try {
    await requireAdminSession();
  } catch {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const fastApiBase = getFastApiBaseUrl();
  if (fastApiBase) {
    const token = req.cookies.get(SESSION_COOKIE)?.value;
    try {
      const upstream = await fetch(
        `${fastApiBase}/api/jarvis/approvals/stream`,
        {
          headers: token ? { cookie: `${SESSION_COOKIE}=${token}` } : {},
          signal: req.signal,
          cache: "no-store",
        },
      );
      if (upstream.ok && upstream.body) {
        return new Response(upstream.body, {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
          },
        });
      }
    } catch {
      // Fall through to local keepalive stream
    }
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode('event: connected\ndata: {"ok":true}\n\n'),
      );
      const timer = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          clearInterval(timer);
        }
      }, 15_000);
      req.signal.addEventListener(
        "abort",
        () => {
          clearInterval(timer);
          try {
            controller.close();
          } catch {
            // Already closed
          }
        },
        { once: true },
      );
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
