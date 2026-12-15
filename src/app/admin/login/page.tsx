/**
 * @file page.tsx
 * @description Portfolio Command Deck login.
 *              Loopback and `pnpm dev` use admin email/password.
 *              Public hosts keep Google OAuth SSO.
 */

import { headers } from "next/headers";

import { OwnerLogin } from "@/components/auth/owner-login";
import { prefersLocalPasswordLogin } from "@/lib/local-dev-host";

export default async function AdminLoginPage() {
  const reqHeaders = await headers();
  const host =
    reqHeaders.get("x-forwarded-host") || reqHeaders.get("host") || "";

  return (
    <OwnerLogin
      variant="admin"
      passwordLogin={prefersLocalPasswordLogin(host)}
    />
  );
}
