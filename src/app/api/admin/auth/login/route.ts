import { NextResponse } from "next/server";

import { checkRateLimit } from "@/server/auth/rate-limit";
import { verifyPassword } from "@/server/auth/password";
import {
  createSessionToken,
  setSessionCookie,
} from "@/server/auth/session";
import { findAdminByEmail } from "@/server/repositories/admin-user.repository";
import { loginSchema } from "@/server/validators/auth.schema";

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 400 },
    );
  }

  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";
  const rate = checkRateLimit(`${ip}:${parsed.data.email}`);

  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many login attempts. Try again later." },
      { status: 429 },
    );
  }

  const admin = await findAdminByEmail(parsed.data.email);

  if (!admin) {
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 401 },
    );
  }

  const valid = await verifyPassword(parsed.data.password, admin.passwordHash);

  if (!valid) {
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 401 },
    );
  }

  const token = await createSessionToken({
    sub: admin.id,
    email: admin.email,
    name: admin.name,
  });

  await setSessionCookie(token);

  return NextResponse.json({
    user: { id: admin.id, email: admin.email, name: admin.name },
  });
}