import { fetchFastApiJson } from "@/lib/fastapi-bridge";
import { NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const limit = searchParams.get("limit") || "50";
    const before = searchParams.get("before") || "";
    const data = await fetchFastApiJson(
      `/api/jarvis/messages?limit=${limit}&before=${before}`,
      {
        headers: { cookie: request.headers.get("cookie") || "" },
      },
    );
    return NextResponse.json(data);
  } catch {
    return NextResponse.json(
      { error: "Failed to fetch messages" },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const data = await fetchFastApiJson("/api/jarvis/messages", {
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
      { error: "Failed to create message" },
      { status: 500 },
    );
  }
}
