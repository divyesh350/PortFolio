/**
 * @file page.tsx
 * @description Server Component route for /admin/jarvis Command Center.
 *              Loads initial task summaries, habit streaks, debt and budget metrics,
 *              and recent autonomous chat history.
 *
 * @responsibilities
 * - Authenticate via requireAdminSession() through getJarvisCommandCenterDataAction().
 * - Fetch initial command center payload on the server.
 * - Render CommandCenter client container.
 *
 * @dependencies
 * - src/server/actions/jarvis-phase2.actions.ts: getJarvisCommandCenterDataAction
 * - src/components/admin/jarvis/command-center.tsx: CommandCenter container
 *
 * @usedBy
 * - Next.js App Router (/admin/jarvis)
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { getJarvisCommandCenterDataAction } from "@/server/actions/jarvis-phase2.actions";
import { CommandCenter } from "@/components/admin/jarvis/command-center";

export const metadata = {
  title: "JARVIS Command Center | Admin Dashboard",
};

export default async function AdminJarvisPage() {
  const result = await getJarvisCommandCenterDataAction();

  if (!result.success || !result.data) {
    return (
      <div className="rounded-lg border border-red/40 bg-red/10 p-6 text-red">
        <h2 className="font-display text-xl font-bold uppercase mb-2">
          Failed to load JARVIS Command Center
        </h2>
        <p className="text-sm">
          {result.error ||
            "An error occurred while loading command center data."}
        </p>
      </div>
    );
  }

  return <CommandCenter initialData={result.data} />;
}
