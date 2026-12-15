/**
 * @file page.tsx
 * @description JARVIS login.
 *              Loopback and `pnpm dev` use admin email/password.
 *              Public hosts keep Google OAuth SSO.
 */

import { headers } from "next/headers";

import { OwnerLogin } from "@/components/auth/owner-login";
import { prefersLocalPasswordLogin } from "@/lib/local-dev-host";

export default async function JarvisLoginPage() {
  const reqHeaders = await headers();
  const host =
    reqHeaders.get("x-forwarded-host") || reqHeaders.get("host") || "";

  return (
    <OwnerLogin
      variant="jarvis"
      passwordLogin={prefersLocalPasswordLogin(host)}
    />
  );
}
