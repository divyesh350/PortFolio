import { fetchFastApiJson } from "@/lib/fastapi-bridge";
import { NextRequest, NextResponse } from "next/server";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const body = await request.json();
    const data = await fetchFastApiJson(`/api/admin/skills/marquee/${id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        cookie: request.headers.get("cookie") || "",
      },
      body: JSON.stringify(body),
    });
    return NextResponse.json(data);
  } catch {
    return NextResponse.json(
      { error: "Failed to update marquee row" },
      { status: 500 },
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    await fetchFastApiJson(`/api/admin/skills/marquee/${id}`, {
      method: "DELETE",
      headers: { cookie: request.headers.get("cookie") || "" },
    });
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json(
      { error: "Failed to delete marquee row" },
      { status: 500 },
    );
  }
}
