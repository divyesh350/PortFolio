/**
 * @file user-service.ts
 * @description Manages Google OAuth SSO user provisioning, .env ADMIN_EMAIL gating,
 *              legacy single-tenant row backfill, and signed waitlist context cookies.
 *
 * @responsibilities
 * - Evaluate ADMIN_EMAIL and SAAS_MODE access gates
 * - Upsert active owner/member or non-privileged waitlist User records
 * - Backfill orphaned single-tenant rows to the owner User
 * - Sign and verify short-lived jarvis_waitlist_ctx cookies
 */

import { jwtVerify, SignJWT } from "jose";
import { getPrisma } from "@/server/db/prisma";

export const WAITLIST_CONTEXT_COOKIE = "jarvis_waitlist_ctx";
const WAITLIST_COOKIE_MAX_AGE_SECONDS = 900; // 15 minutes

export interface WaitlistContextPayload {
  userId: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
}

export interface GoogleUserInput {
  email: string;
  name?: string | null;
  avatarUrl?: string | null;
  googleSub?: string | null;
}

function getAuthSecret(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("AUTH_SECRET must be at least 32 characters");
  }
  return new TextEncoder().encode(secret);
}

/**
 * Checks whether an email matches the comma-separated ADMIN_EMAIL allowlist.
 * Always reads from process.env so the owner gate cannot be bypassed at runtime.
 */
export function isAuthorizedAdminEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;

  const rawAdminEmails = process.env.ADMIN_EMAIL ?? "";
  const allowed = rawAdminEmails
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);

  return allowed.includes(normalized);
}

/**
 * Returns true when public multi-tenant SAAS_MODE is explicitly enabled.
 */
export function isSaasModeEnabled(): boolean {
  return process.env.SAAS_MODE === "true";
}

/**
 * Upserts an authorized owner/member or non-privileged waitlist User record.
 * Waitlist users preserve any existing saasWaitlistOptInAt timestamp.
 */
export async function upsertGoogleUser(
  input: GoogleUserInput,
  options: { isOwner: boolean; isActiveAccess: boolean },
) {
  const normalizedEmail = input.email.trim().toLowerCase();
  const role = options.isOwner
    ? "owner"
    : options.isActiveAccess
      ? "member"
      : "waitlist";
  const status = options.isActiveAccess ? "active" : "waitlist";

  return getPrisma().user.upsert({
    where: { email: normalizedEmail },
    create: {
      email: normalizedEmail,
      name: input.name ?? null,
      avatarUrl: input.avatarUrl ?? null,
      googleSub: input.googleSub ?? null,
      role,
      status,
      lastLoginAt: new Date(),
    },
    update: {
      name: input.name ?? undefined,
      avatarUrl: input.avatarUrl ?? undefined,
      googleSub: input.googleSub ?? undefined,
      role,
      status,
      lastLoginAt: new Date(),
    },
  });
}

/**
 * Idempotently binds any legacy single-tenant rows (where userId IS NULL)
 * to the owner User record upon first owner login.
 */
export async function ensureOwnerUserAndBackfill(
  ownerUserId: string,
): Promise<void> {
  const prisma = getPrisma();
  await Promise.all([
    prisma.jarvisSettings.updateMany({
      where: { userId: null },
      data: { userId: ownerUserId },
    }),
    prisma.resumeDocument.updateMany({
      where: { userId: null },
      data: { userId: ownerUserId },
    }),
    prisma.personaRule.updateMany({
      where: { userId: null },
      data: { userId: ownerUserId },
    }),
    prisma.lifeGoal.updateMany({
      where: { userId: null },
      data: { userId: ownerUserId },
    }),
    prisma.jarvisTask.updateMany({
      where: { userId: null },
      data: { userId: ownerUserId },
    }),
  ]);
}

/**
 * Signs a short-lived HttpOnly cookie payload for non-admin waitlist users
 * so the Coming Soon dialog can display their verified profile and confirm opt-in.
 */
export async function signWaitlistContextCookie(
  payload: WaitlistContextPayload,
): Promise<string> {
  return new SignJWT({
    userId: payload.userId,
    email: payload.email,
    name: payload.name,
    avatarUrl: payload.avatarUrl,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(payload.userId)
    .setIssuedAt()
    .setExpirationTime(`${WAITLIST_COOKIE_MAX_AGE_SECONDS}s`)
    .sign(getAuthSecret());
}

/**
 * Verifies and decodes the jarvis_waitlist_ctx cookie.
 */
export async function verifyWaitlistContextCookie(
  token: string,
): Promise<WaitlistContextPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getAuthSecret(), {
      algorithms: ["HS256"],
    });

    const userId = typeof payload.userId === "string" ? payload.userId : null;
    const email = typeof payload.email === "string" ? payload.email : null;
    const name = typeof payload.name === "string" ? payload.name : null;
    const avatarUrl =
      typeof payload.avatarUrl === "string" ? payload.avatarUrl : null;

    if (!userId || !email) {
      return null;
    }

    return { userId, email, name, avatarUrl };
  } catch {
    return null;
  }
}
