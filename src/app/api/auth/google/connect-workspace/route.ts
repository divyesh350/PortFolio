import { proxyRequestToFastApi } from "@/lib/fastapi-bridge";
import { NextRequest } from "next/server";

export async function GET(request: NextRequest) {
  return proxyRequestToFastApi(
    request,
    `/api/auth/google/connect-workspace${request.nextUrl.search}`,
  );
}
