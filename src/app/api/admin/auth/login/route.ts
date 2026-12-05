import { NextResponse } from "next/server";
import { verifyPasswordConstantTime } from "@/server/auth/password";
import { checkDistributedRateLimit } from "@/server/auth/rate-limit";
import { createSessionToken, setSessionCookie } from "@/server/auth/session";
import { getTrustedClientIp, parseJsonBody } from "@/server/http/api-route";
import { findAdminByEmail } from "@/server/repositories/admin-user.repository";
import { loginSchema } from "@/server/validators/auth.schema";

export async function POST(request: Request) {
  const parsedBody = await parseJsonBody(request, loginSchema, 16 * 1024);
  if (!parsedBody.ok) {
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 400 },
    );
  }

  const ip = getTrustedClientIp(request);
  const rate = await checkDistributedRateLimit(
    `login:${ip}:${parsedBody.data.email.toLowerCase()}`,
  );

  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many login attempts. Try again later." },
      { status: 429 },
    );
  }

  const admin = await findAdminByEmail(parsedBody.data.email);
  const valid = await verifyPasswordConstantTime(
    parsedBody.data.password,
    admin?.passwordHash,
  );

  if (!admin || !valid) {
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
