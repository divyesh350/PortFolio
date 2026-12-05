/**
 * @file reauth.ts
 * @description Admin password re-authentication check for high-sensitivity vault
 *              operations (`import_vault`, `test`, `revoke` on `/api/admin/browser/logins/*`).
 *
 * @responsibilities
 * - Verify submitted admin password against stored `AdminUser` hash via scrypt + timingSafeEqual.
 *
 * @dependencies
 * - @/server/db/prisma: getPrisma
 * - @/server/auth/password: verifyPassword
 *
 * @usedBy
 * - src/app/api/admin/browser/logins/[site]/route.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { getPrisma } from "@/server/db/prisma";
import { verifyPassword } from "./password";

export async function verifyAdminReauthPassword(
  password: string,
  userEmail?: string | null,
): Promise<boolean> {
  const clean = password?.trim() ?? "";
  if (!clean) return false;

  try {
    const prisma = getPrisma();
    const admin = userEmail
      ? await prisma.adminUser.findUnique({ where: { email: userEmail } })
      : await prisma.adminUser.findFirst();
    if (!admin?.passwordHash) return false;
    return await verifyPassword(clean, admin.passwordHash);
  } catch {
    return false;
  }
}
