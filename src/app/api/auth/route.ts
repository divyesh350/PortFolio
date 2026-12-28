import { proxyRequestToFastApi } from "@/lib/fastapi-bridge";
import { NextRequest } from "next/server";

export async function POST(request: NextRequest) {
  return proxyRequestToFastApi(request, "/api/auth/login");
}
