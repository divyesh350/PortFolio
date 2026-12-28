import { proxyRequestToFastApi } from "@/lib/fastapi-bridge";
import { NextRequest } from "next/server";

export async function GET(request: NextRequest) {
  return proxyRequestToFastApi(request, "/api/jarvis/skills");
}

export async function POST(request: NextRequest) {
  return proxyRequestToFastApi(request, "/api/jarvis/skills");
}
