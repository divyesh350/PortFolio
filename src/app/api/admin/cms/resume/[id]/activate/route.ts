import { fetchFastApiJson } from "@/lib/fastapi-bridge";
import { NextRequest, NextResponse } from "next/server";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const data = await fetchFastApiJson(`/api/admin/resume/${id}/activate`, {
      method: "POST",
      headers: { cookie: request.headers.get("cookie") || "" },
    });
    return NextResponse.json(data);
  } catch {
    return NextResponse.json(
      { error: "Failed to activate resume" },
      { status: 500 },
    );
  }
}
