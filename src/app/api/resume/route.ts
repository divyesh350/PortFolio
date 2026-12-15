import { fetchFastApiJson } from "@/lib/fastapi-bridge";
import { NextRequest, NextResponse } from "next/server";

export async function GET(_request: NextRequest) {
  try {
    const data = await fetchFastApiJson("/api/resume");
    // Forward the response with proper headers
    const response = NextResponse.json(data);
    return response;
  } catch {
    return NextResponse.json({ error: "Resume not found" }, { status: 404 });
  }
}
