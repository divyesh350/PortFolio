import { fetchFastApiJson } from "@/lib/fastapi-bridge";
import { NextResponse } from "next/server";

export async function GET() {
  try {
    const data = await fetchFastApiJson("/api/health");
    return NextResponse.json(data);
  } catch {
    return NextResponse.json({ status: "degraded" }, { status: 503 });
  }
}
