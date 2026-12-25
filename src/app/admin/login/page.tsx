/**
 * @file page.tsx
 * @description Portfolio Command Deck login.
 *              Loopback and `pnpm dev` use admin email/password.
 *              Public hosts keep Google OAuth SSO.
 */

import { OwnerLoginPage } from "@/components/auth/owner-login-page";

export default function AdminLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  return <OwnerLoginPage variant="admin" searchParams={searchParams} />;
}
