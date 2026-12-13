/**
 * SSE proxy for orb-tethered job telemetry (`GET /api/jarvis/jobs/stream`).
 */

import { getFastApiBaseUrl } from "@/lib/fastapi-bridge";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const base = getFastApiBaseUrl();
  if (!base) {
    const stream = new ReadableStream({
      start(controller) {
        const enc = new TextEncoder();
        const id = setInterval(() => {
          controller.enqueue(enc.encode(": ping\n\n"));
        }, 15000);
        request.signal.addEventListener("abort", () => {
          clearInterval(id);
          controller.close();
        });
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      },
    });
  }

  const cookie = request.headers.get("cookie") ?? "";
  const upstream = await fetch(`${base}/api/jarvis/jobs/stream`, {
    headers: { cookie },
    signal: request.signal,
  });
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "X-Accel-Buffering": "no",
    },
  });
}
