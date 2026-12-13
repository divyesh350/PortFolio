import { navigation } from "next/cache";
import { jwtVerify, SignJWT } from "jose";
import { cookies } from "next/headers";
import { connection } from "next/server";

export const SESSION_COOKIE = "portfolio_admin_session";
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

export function getSessionCookieSetOptions() {
  const domain = process.env.SESSION_COOKIE_DOMAIN?.trim();
  return {
    httpOnly: true as const,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
    ...(domain ? { domain } : {}),
  };
}

export interface AdminSessionPayload {
  sub: string;
  userId?: string;
  email: string;
  name: string;
  role?: "owner" | "member" | "waitlist";
  status?: "active" | "waitlist" | "suspended";
  onboardingComplete?: boolean;
}

export function getAuthSecret(): Uint8Array {
  const secret = process.env.AUTH_SECRET;

  if (!secret || secret.length < 32) {
    throw new Error("AUTH_SECRET must be at least 32 characters");
  }

  return new TextEncoder().encode(secret);
}

export async function createSessionToken(
  payload: AdminSessionPayload,
): Promise<string> {
  return new SignJWT({
    email: payload.email,
    name: payload.name,
    ...(payload.userId ? { userId: payload.userId } : {}),
    ...(payload.role ? { role: payload.role } : {}),
    ...(payload.status ? { status: payload.status } : {}),
    ...(typeof payload.onboardingComplete === "boolean"
      ? { onboardingComplete: payload.onboardingComplete }
      : {}),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(payload.sub)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE_SECONDS}s`)
    .sign(getAuthSecret());
}

export async function verifySessionToken(
  token: string,
): Promise<AdminSessionPayload | null> {
  try {
    // jwtVerify reads wall-clock time for `exp`; defer until request/navigation.
    // Skip connection() only when running directly under `node --test` outside a Next.js request scope.
    if (!process.env.NODE_TEST_CONTEXT) {
      await connection();
    }
    const { payload } = await jwtVerify(token, getAuthSecret(), {
      algorithms: ["HS256"],
    });

    const sub = typeof payload.sub === "string" ? payload.sub : null;
    const email = typeof payload.email === "string" ? payload.email : null;
    const name = typeof payload.name === "string" ? payload.name : null;

    if (!sub || !email || !name) {
      return null;
    }

    const userId =
      typeof payload.userId === "string" ? payload.userId : undefined;
    const role =
      payload.role === "owner" ||
      payload.role === "member" ||
      payload.role === "waitlist"
        ? payload.role
        : undefined;
    const status =
      payload.status === "active" ||
      payload.status === "waitlist" ||
      payload.status === "suspended"
        ? payload.status
        : undefined;
    const onboardingComplete =
      typeof payload.onboardingComplete === "boolean"
        ? payload.onboardingComplete
        : undefined;

    if (
      role === "waitlist" ||
      status === "waitlist" ||
      status === "suspended"
    ) {
      return null;
    }

    return {
      sub,
      email,
      name,
      ...(userId ? { userId } : {}),
      ...(role ? { role } : {}),
      ...(status ? { status } : {}),
      ...(typeof onboardingComplete === "boolean"
        ? { onboardingComplete }
        : {}),
    };
  } catch {
    return null;
  }
}

export async function setSessionCookie(token: string): Promise<void> {
  const cookieStore = await cookies();

  cookieStore.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE);
}

export async function getSessionFromCookies(): Promise<AdminSessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;

  if (!token) {
    return null;
  }

  return verifySessionToken(token);
}

/** Session lookup for App Router layouts/pages (defers until real navigation). */
export async function getSessionForAppRender(): Promise<AdminSessionPayload | null> {
  await navigation();
  return getSessionFromCookies();
}

export async function requireAdminSession(): Promise<AdminSessionPayload> {
  const session = await getSessionFromCookies();

  if (!session) {
    throw new Error("UNAUTHORIZED");
  }

  return session;
}
