import { type NextRequest } from "next/server";
import { ZodError } from "zod";
import { getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/server/db/prisma";
import {
  handleLifeOsError,
  jsonNoStore,
  proxyLifeOsToFastApi,
  requireLifeOsAdmin,
} from "@/server/jarvis/life-os/api-helpers";
import { commandCenterLayoutPatchSchema } from "@/server/validators/command-center.schema";

export async function PATCH(request: NextRequest) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  if (getFastApiBaseUrl()) {
    return proxyLifeOsToFastApi({
      path: "/api/jarvis/command-center/layout",
      method: "PATCH",
      contextLabel: "PATCH /api/jarvis/command-center/layout",
      req: request,
      forwardJsonBody: true,
    });
  }

  try {
    const body = commandCenterLayoutPatchSchema.parse(await request.json());
    const prisma = getPrisma();
    const settings = await prisma.jarvisSettings.findFirst();
    if (!settings) {
      return jsonNoStore({ error: "Settings not found" }, 404);
    }
    await prisma.jarvisSettings.update({
      where: { id: settings.id },
      data: {
        ...(body.commandCenterLayoutJson
          ? {
              commandCenterLayoutJson:
                body.commandCenterLayoutJson as Prisma.InputJsonValue,
            }
          : {}),
        ...(body.dashboardTimezonesJson
          ? {
              dashboardTimezonesJson:
                body.dashboardTimezonesJson as Prisma.InputJsonValue,
            }
          : {}),
        ...(body.pinnedMicroAppsJson
          ? {
              pinnedMicroAppsJson:
                body.pinnedMicroAppsJson as Prisma.InputJsonValue,
            }
          : {}),
      },
    });
    return jsonNoStore({ ok: true });
  } catch (err) {
    if (err instanceof ZodError) {
      return jsonNoStore(
        { error: err.issues[0]?.message ?? "Invalid layout" },
        400,
      );
    }
    return handleLifeOsError(err, "PATCH /api/jarvis/command-center/layout");
  }
}
