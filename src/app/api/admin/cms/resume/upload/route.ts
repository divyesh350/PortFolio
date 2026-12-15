import { fetchFastApiJson } from "@/lib/fastapi-bridge";
import { NextRequest, NextResponse } from "next/server";

export async function POST(request: NextRequest) {
  try {
    const formData = await request.formData();
    const data = await fetchFastApiJson("/api/admin/resume/upload", {
      method: "POST",
      headers: { cookie: request.headers.get("cookie") || "" },
      body: formData,
    });
    return NextResponse.json(data);
  } catch {
    return NextResponse.json(
      { error: "Failed to upload resume" },
      { status: 500 },
    );
  }
}
