/**
 * @file user-service.ts
 * @description Manages Google OAuth SSO user provisioning, .env ADMIN_EMAIL gating,
 *              legacy single-tenant row backfill, onboarding step updates, and
 *              signed waitlist context cookies.
 *
 * @responsibilities
 * - Evaluate ADMIN_EMAIL and SAAS_MODE access gates
 * - Upsert active owner/member or non-privileged waitlist User records
 * - Backfill orphaned single-tenant rows to the owner User
 * - Sign and verify short-lived jarvis_waitlist_ctx cookies
 */

import { jwtVerify, SignJWT } from "jose";
import { getAuthSecret, type AdminSessionPayload } from "@/server/auth/session";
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

export type UserServicePrismaClient = ReturnType<typeof getPrisma>;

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
 * Suspended non-owner accounts remain suspended even if SAAS_MODE is enabled.
 */
export async function upsertGoogleUser(
  input: GoogleUserInput,
  options: { isOwner: boolean; isActiveAccess: boolean },
  prismaOverride?: UserServicePrismaClient,
) {
  const prisma = prismaOverride ?? getPrisma();
  const normalizedEmail = input.email.trim().toLowerCase();
  const existing = await prisma.user
    .findUnique({
      where: { email: normalizedEmail },
      select: { id: true, role: true, status: true },
    })
    .catch(() => null);

  const isSuspendedNonOwner =
    !options.isOwner && existing?.status === "suspended";

  const role = isSuspendedNonOwner
    ? existing.role
    : options.isOwner
      ? "owner"
      : options.isActiveAccess
        ? "member"
        : "waitlist";
  const status = isSuspendedNonOwner
    ? "suspended"
    : options.isActiveAccess
      ? "active"
      : "waitlist";

  return prisma.user.upsert({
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
  prismaOverride?: UserServicePrismaClient,
): Promise<void> {
  const prisma = prismaOverride ?? getPrisma();

  const existingOwnerSettings = await prisma.jarvisSettings
    .findUnique({
      where: { userId: ownerUserId },
      select: { id: true },
    })
    .catch(() => null);

  await Promise.all([
    existingOwnerSettings
      ? Promise.resolve({ count: 0 })
      : prisma.jarvisSettings.updateMany({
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
 * Resolves the canonical `User` record for an authenticated admin session,
 * creating/linking one seamlessly if the session originated from legacy password login.
 */
export async function resolveOrEnsureSessionUser(
  session: AdminSessionPayload,
  prismaOverride?: UserServicePrismaClient,
) {
  const prisma = prismaOverride ?? getPrisma();
  if (session.userId) {
    const byId = await prisma.user.findUnique({
      where: { id: session.userId },
    });
    if (byId) return byId;
  }

  const normalizedEmail = session.email.trim().toLowerCase();
  const isOwner =
    session.role === "owner" || isAuthorizedAdminEmail(normalizedEmail);

  return prisma.user.upsert({
    where: { email: normalizedEmail },
    create: {
      email: normalizedEmail,
      name: session.name,
      role: isOwner ? "owner" : "member",
      status: "active",
      lastLoginAt: new Date(),
    },
    update: {
      lastLoginAt: new Date(),
    },
  });
}

/**
 * Persists User.onboardingStep progress (never regressing completed onboarding).
 */
export async function updateUserOnboardingStep(
  session: AdminSessionPayload,
  step: number,
  prismaOverride?: UserServicePrismaClient,
): Promise<void> {
  const user = await resolveOrEnsureSessionUser(session, prismaOverride);
  if (user.onboardingCompletedAt) return;
  const prisma = prismaOverride ?? getPrisma();
  await prisma.user.update({
    where: { id: user.id },
    data: { onboardingStep: Math.max(user.onboardingStep, step) },
  });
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
