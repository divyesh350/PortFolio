/**
 * @file page.tsx
 * @description Redirect route keeping legacy `/admin/jarvis` bookmarks routed cleanly
 *              onto `/admin/chat` (monochrome CommandChatV9 workspace).
 */

import { redirect } from "next/navigation";

export default function LegacyJarvisPageRedirect() {
  redirect("/admin/chat");
}
