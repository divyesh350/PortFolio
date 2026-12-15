import { fetchFastApiJson } from "@/lib/fastapi-bridge";
import { NextRequest, NextResponse } from "next/server";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const data = await fetchFastApiJson("/api/admin/experience/reorder", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie: request.headers.get("cookie") || "",
      },
      body: JSON.stringify(body),
    });
    return NextResponse.json(data);
  } catch {
    return NextResponse.json(
      { error: "Failed to reorder experience" },
      { status: 500 },
    );
  }
}
