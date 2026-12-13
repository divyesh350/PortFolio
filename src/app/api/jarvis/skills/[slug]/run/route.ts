import { type NextRequest } from "next/server";
import { getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import { requireAdminSession } from "@/server/auth/session";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  await requireAdminSession();
  const { slug } = await context.params;
  const base = getFastApiBaseUrl();
  if (!base) {
    return Response.json(
      {
        error:
          "Headless skill runs require FastAPI (OBSIDIAN vault + skill runner). Set FASTAPI_INTERNAL_URL.",
      },
      { status: 503 },
    );
  }

  const body = await request.text();
  const upstream = await fetch(`${base}/api/jarvis/skills/${slug}/run`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie: request.headers.get("cookie") ?? "",
    },
    body: body || "{}",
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
