/**
 * @file page.tsx
 * @description Redirect route for legacy /admin/jarvis/finance -> /admin/finance.
 *
 * @responsibilities
 * - Permanently keep old /admin/jarvis/finance bookmarks working via server redirect.
 *
 * @dependencies
 * - next/navigation: redirect
 *
 * @usedBy
 * - Next.js App Router (/admin/jarvis/finance)
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { redirect } from "next/navigation";

export default function LegacyAdminJarvisFinanceRedirectPage() {
  redirect("/admin/finance");
}
