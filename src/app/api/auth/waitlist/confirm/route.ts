/**
 * @file route.ts
 * @description Confirms SaaS launch waitlist opt-in for non-admin users verified
 *              via the signed jarvis_waitlist_ctx HttpOnly cookie.
 */

import { cookies } from "next/headers";
import { confirmWaitlistOptIn } from "@/server/auth/google-sso";
import { WAITLIST_CONTEXT_COOKIE } from "@/server/auth/user-service";

export async function POST() {
  const cookieStore = await cookies();
  const token = cookieStore.get(WAITLIST_CONTEXT_COOKIE)?.value;
  return confirmWaitlistOptIn(token);
}
