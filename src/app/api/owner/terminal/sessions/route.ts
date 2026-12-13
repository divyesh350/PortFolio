import { fetchOwnerApiJson, getOwnerApiBaseUrl } from "@/lib/owner-api-bridge";
import { NextResponse } from "next/server";

export async function GET() {
  if (!getOwnerApiBaseUrl()) {
    return NextResponse.json({ sessions: [] });
  }
  const data = await fetchOwnerApiJson<{ sessions: unknown[] }>(
    "/api/owner/terminal/sessions",
  );
  return NextResponse.json(data);
}

export async function POST(request: Request) {
  if (!getOwnerApiBaseUrl()) {
    return NextResponse.json(
      { error: "Owner API unavailable" },
      { status: 503 },
    );
  }
  const body = await request.text();
  const data = await fetchOwnerApiJson<Record<string, unknown>>(
    "/api/owner/terminal/sessions",
    { method: "POST", body, headers: { "Content-Type": "application/json" } },
  );
  return NextResponse.json(data);
}
