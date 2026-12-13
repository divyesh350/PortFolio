import { fetchFastApiJson, getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import { NextResponse } from "next/server";

export async function POST(request: Request) {
  const base = getFastApiBaseUrl();
  if (!base) {
    return NextResponse.json({ proposals: [] });
  }
  const body = await request.text();
  const data = await fetchFastApiJson<{ proposals: unknown[] }>(
    "/api/jarvis/skills/discover",
    { method: "POST", body, headers: { "Content-Type": "application/json" } },
  );
  return NextResponse.json(data);
}
