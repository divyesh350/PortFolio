/**
 * @file route.ts
 * @description Save Places rows to Brain, create follow-up tasks, or export CSV.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import { addMemoryEntry } from "@/server/jarvis/memory-repository";
import { createTask } from "@/server/jarvis/task-repository";

const placeSchema = z.object({
  name: z.string().trim().min(1).max(200),
  area: z.string().max(300).optional(),
  phone: z.string().max(40).optional().nullable(),
  mapsUrl: z.string().max(500).optional().nullable(),
  websiteLabel: z.string().max(80).optional(),
  websiteUri: z.string().max(500).optional().nullable(),
});

const bodySchema = z.object({
  action: z.enum(["save_brain", "create_tasks", "export_csv"]),
  places: z.array(placeSchema).min(1).max(60),
});

function toCsv(places: z.infer<typeof placeSchema>[]): string {
  const header = "name,area,phone,maps,website";
  const lines = places.map((place) =>
    [
      place.name,
      place.area || "",
      place.phone || "",
      place.mapsUrl || "",
      place.websiteLabel || "",
    ]
      .map((cell) => `"${cell.replace(/"/g, '""')}"`)
      .join(","),
  );
  return [header, ...lines].join("\n");
}

export async function POST(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid Places action." },
      { status: 400 },
    );
  }
  if (parsed.data.action === "export_csv") {
    return new NextResponse(toCsv(parsed.data.places), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": "attachment; filename=places.csv",
      },
    });
  }
  if (parsed.data.action === "create_tasks") {
    const created = [];
    for (const place of parsed.data.places) {
      const task = await createTask({
        title: `Contact ${place.name}`,
        description: [
          place.area,
          place.phone,
          place.mapsUrl,
          place.websiteLabel,
        ]
          .filter(Boolean)
          .join(" · "),
        projectTag: "career",
        priority: "medium",
      });
      created.push(task.id);
    }
    return NextResponse.json({ ok: true, taskIds: created });
  }
  const content = parsed.data.places
    .map(
      (place) =>
        `${place.name} — ${place.area || "area unknown"} — ${place.phone || "no phone"} — ${place.websiteLabel || "No website on Google"} — ${place.mapsUrl || ""}`,
    )
    .join("\n");
  try {
    const memory = await addMemoryEntry(content, "career");
    return NextResponse.json({ ok: true, memoryId: memory.id });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Could not save to Brain.",
      },
      { status: 400 },
    );
  }
}
