import { fetchFastApiJson, getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import { NextResponse } from "next/server";

export async function POST() {
  const base = getFastApiBaseUrl();
  if (!base) {
    return NextResponse.json({ error: "FastAPI unavailable" }, { status: 503 });
  }
  const data = await fetchFastApiJson<Record<string, unknown>>(
    "/api/jarvis/voice/live-token",
    { method: "POST" },
  );
  return NextResponse.json(data, {
    headers: { "Cache-Control": "no-store" },
  });
}
