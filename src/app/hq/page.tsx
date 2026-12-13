/**
 * @file page.tsx
 * @description JARVIS v14 HQ dual-mode Command Center (`PUBLIC_HOST/hq`).
 */

import { connection } from "next/server";
import { AgenticCommandCenter } from "@/components/admin/command-center/AgenticCommandCenter";
import { fetchOwnerApiJson } from "@/lib/owner-api-bridge";
import { getCommandCenterSnapshot } from "@/server/jarvis/v13/command-center-service";

export const metadata = {
  title: "Owner HQ | JARVIS",
};

/** Owner HQ always reads cookies / owner API at request time. */
export const instant = false;

interface HqPageProps {
  searchParams: Promise<{ mode?: string; artifact?: string }>;
}

export default async function HqCommandCenterPage({
  searchParams,
}: HqPageProps) {
  await connection();
  const params = await searchParams;
  const ownerHq = params.mode === "hq";

  let initial: Awaited<ReturnType<typeof getCommandCenterSnapshot>>;
  try {
    initial = ownerHq
      ? await fetchOwnerApiJson("/api/owner/command-center")
      : await fetchOwnerApiJson("/api/owner/personal/command-center");
  } catch {
    initial = await getCommandCenterSnapshot();
  }

  return (
    <AgenticCommandCenter
      plane={ownerHq ? "owner_hq" : "owner_personal"}
      initial={initial as never}
      chatHref="/admin/chat"
    />
  );
}
