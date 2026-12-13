import { getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import {
  proxyLifeOsToFastApi,
  requireLifeOsAdmin,
} from "@/server/jarvis/life-os/api-helpers";
import { getPrisma } from "@/server/db/prisma";

const CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: https:; frame-ancestors 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;
  const { id } = await context.params;

  if (getFastApiBaseUrl()) {
    return proxyLifeOsToFastApi({
      path: `/api/jarvis/artifacts/${id}/preview`,
      method: "GET",
      contextLabel: "GET /api/jarvis/artifacts/[id]/preview",
    });
  }

  const prisma = getPrisma();
  const row = await prisma.jarvisArtifact.findFirst({ where: { id } });
  if (!row?.contentText || !["html", "micro_app"].includes(row.kind)) {
    return new Response("Preview unavailable", { status: 400 });
  }
  return new Response(row.contentText, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": CSP,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "private, no-store",
    },
  });
}
