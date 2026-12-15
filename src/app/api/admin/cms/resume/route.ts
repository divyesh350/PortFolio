import { fetchFastApiJson } from "@/lib/fastapi-bridge";
import { NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest) {
  try {
    const data = await fetchFastApiJson("/api/admin/resume", {
      headers: { cookie: request.headers.get("cookie") || "" },
    });
    return NextResponse.json(data);
  } catch {
    return NextResponse.json(
      { error: "Failed to fetch resumes" },
      { status: 500 },
    );
  }
}
