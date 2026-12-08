/**
 * @file route.ts
 * @description Confirms SaaS launch waitlist opt-in for non-admin users verified
 *              via the signed jarvis_waitlist_ctx HttpOnly cookie.
 */

import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getPrisma } from "@/server/db/prisma";
import {
  verifyWaitlistContextCookie,
  WAITLIST_CONTEXT_COOKIE,
} from "@/server/auth/user-service";

export async function POST() {
  const cookieStore = await cookies();
  const token = cookieStore.get(WAITLIST_CONTEXT_COOKIE)?.value;

  if (!token) {
    return NextResponse.json(
      { error: "Waitlist session expired. Please sign in again." },
      { status: 401 },
    );
  }

  const context = await verifyWaitlistContextCookie(token);
  if (!context) {
    return NextResponse.json(
      { error: "Invalid waitlist session." },
      { status: 401 },
    );
  }

  const updated = await getPrisma().user.update({
    where: { id: context.userId },
    data: { saasWaitlistOptInAt: new Date() },
    select: {
      id: true,
      email: true,
      saasWaitlistOptInAt: true,
    },
  });

  return NextResponse.json({
    ok: true,
    email: updated.email,
    saasWaitlistOptInAt: updated.saasWaitlistOptInAt,
  });
}
