import { timingSafeEqual } from "node:crypto";

import { SignJWT } from "jose";
import { NextRequest, NextResponse } from "next/server";

import {
  getFastApiBaseUrl,
  proxyRequestToFastApi,
  SESSION_COOKIE,
} from "@/lib/fastapi-bridge";

const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

function sameSecret(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

export async function POST(request: NextRequest) {
  if (getFastApiBaseUrl()) {
    return proxyRequestToFastApi(request, "/api/auth/login");
  }

  let body: { email?: unknown; password?: unknown };
  try {
    body = (await request.json()) as { email?: unknown; password?: unknown };
  } catch {
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 400 },
    );
  }

  const email =
    typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const adminEmail = (process.env.ADMIN_EMAIL ?? "").trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD ?? "";
  const secret = process.env.AUTH_SECRET?.trim() ?? "";

  if (!sameSecret(email, adminEmail) || !sameSecret(password, adminPassword)) {
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 401 },
    );
  }

  if (secret.length < 32) {
    return NextResponse.json(
      { error: "Authentication is not configured" },
      { status: 500 },
    );
  }

  const token = await new SignJWT({
    sub: "admin",
    email: adminEmail,
    name: "Admin",
    tenantId: "default",
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SECONDS)
    .sign(new TextEncoder().encode(secret));

  const host =
    request.headers.get("x-forwarded-host") ||
    request.headers.get("host") ||
    "";
  const hostname = host.split(":")[0]?.trim().toLowerCase() ?? "";
  const proto =
    request.headers.get("x-forwarded-proto") ||
    request.nextUrl.protocol.replace(":", "");
  const secure =
    proto === "https" &&
    hostname !== "localhost" &&
    hostname !== "127.0.0.1" &&
    hostname !== "::1";

  const response = NextResponse.json({
    user: { id: "admin", email: adminEmail, name: "Admin" },
  });
  response.cookies.set({
    name: SESSION_COOKIE,
    value: token,
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
  return response;
}
