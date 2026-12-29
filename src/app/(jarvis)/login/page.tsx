/**
 * @file page.tsx
 * @description JARVIS login.
 *              Loopback and `pnpm dev` use admin email/password.
 *              Public hosts keep Google OAuth SSO.
 */

import { OwnerLoginPage } from "@/components/auth/owner-login-page";

export default function JarvisLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  return (
    <div className="jv-login">
      <OwnerLoginPage variant="jarvis" searchParams={searchParams} />
    </div>
  );
}
