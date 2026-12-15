import { proxyRequestToFastApi } from "@/lib/fastapi-bridge";
import { NextRequest } from "next/server";

export async function GET(request: NextRequest) {
  return proxyRequestToFastApi(
    request,
    `/api/settings${request.nextUrl.search}`,
  );
}

export async function PATCH(request: NextRequest) {
  return proxyRequestToFastApi(
    request,
    `/api/settings${request.nextUrl.search}`,
  );
}
