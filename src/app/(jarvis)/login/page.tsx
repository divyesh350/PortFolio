/**
 * @file page.tsx
 * @description JARVIS login.
 *              Loopback and `pnpm dev` use admin email/password.
 *              Public hosts keep Google OAuth SSO.
 */

import { OwnerLoginPage } from "@/components/auth/owner-login-page";

export default function JarvisLoginPage() {
  return <OwnerLoginPage variant="jarvis" />;
}
