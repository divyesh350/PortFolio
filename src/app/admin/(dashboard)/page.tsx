/**
 * @file page.tsx
 * @description JARVIS v13 Agentic Command Center (`/admin`) with legacy Today toggle.
 */

import { connection } from "next/server";
import { NeuralCoreToday } from "@/components/admin/today/neural-core/NeuralCoreToday";
import { fetchFastApiJson, getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import {
  getCommandCenterSnapshot,
  type CommandCenterSnapshot,
} from "@/server/jarvis/v13/command-center-service";

export const metadata = {
  title: "Command Center | JARVIS",
};

export default async function AdminCommandCenterPage() {
  await connection();

  let initial: CommandCenterSnapshot;
  try {
    initial = getFastApiBaseUrl()
      ? await fetchFastApiJson<CommandCenterSnapshot>(
          "/api/jarvis/command-center",
        )
      : await getCommandCenterSnapshot();
  } catch {
    initial = await getCommandCenterSnapshot();
  }

  return <NeuralCoreToday plane="tenant" initial={initial} />;
}
