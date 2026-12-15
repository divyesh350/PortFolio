import { fetchFastApiJson } from "@/lib/fastapi-bridge";
import { NextResponse } from "next/server";

export async function GET() {
  try {
    const data = await fetchFastApiJson("/api/portfolio");
    return NextResponse.json(data);
  } catch {
    return NextResponse.json(
      { error: "Failed to fetch portfolio" },
      { status: 500 },
    );
  }
}
