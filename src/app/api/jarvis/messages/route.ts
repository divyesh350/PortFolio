import { proxyRequestToFastApi } from "@/lib/fastapi-bridge";
import { NextRequest } from "next/server";

export async function GET(request: NextRequest) {
  const qs = request.nextUrl.searchParams.toString();
  const suffix = qs ? `?${qs}` : "";
  return proxyRequestToFastApi(request, `/api/jarvis/messages${suffix}`);
}

export async function POST(request: NextRequest) {
  return proxyRequestToFastApi(request, "/api/jarvis/messages");
}
