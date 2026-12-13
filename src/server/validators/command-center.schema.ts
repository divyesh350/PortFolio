import { z } from "zod";
import { COMMAND_CENTER_WIDGET_IDS } from "@/server/jarvis/v13/command-center-layout";

const widgetIdSchema = z.enum(
  COMMAND_CENTER_WIDGET_IDS as unknown as [string, ...string[]],
);

const layoutItemSchema = z.object({
  i: z.string(),
  x: z.number().int(),
  y: z.number().int(),
  w: z.number().int().min(2).max(12),
  h: z.number().int().min(2).max(12),
  static: z.boolean().optional(),
  minW: z.number().int().optional(),
  minH: z.number().int().optional(),
});

export const commandCenterLayoutPatchSchema = z.object({
  commandCenterLayoutJson: z
    .object({
      lg: z.array(layoutItemSchema).optional(),
      md: z.array(layoutItemSchema).optional(),
      sm: z.array(layoutItemSchema).optional(),
      enabledWidgets: z.array(widgetIdSchema),
    })
    .optional(),
  dashboardTimezonesJson: z.array(z.string().min(2)).min(1).max(4).optional(),
  pinnedMicroAppsJson: z.array(z.record(z.string(), z.unknown())).optional(),
});
