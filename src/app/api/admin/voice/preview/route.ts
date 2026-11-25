import { NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { synthesizeAdminVoicePreview } from "@/server/jarvis/voice-service";
import { adminVoicePreviewSchema } from "@/server/validators/provider-secret.schema";

export async function POST(request: Request) {
  try {
    await requireAdminSession();
    const json = await request.json();
    const parsed = adminVoicePreviewSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid preview request.",
        },
        { status: 400 },
      );
    }

    const voiceId =
      parsed.data.activeVoiceProvider === "edge"
        ? parsed.data.activeVoiceId || "en-US-ChristopherNeural"
        : parsed.data.activeVoiceId;

    const buffer = await synthesizeAdminVoicePreview({
      provider: parsed.data.activeVoiceProvider,
      voiceId: voiceId ?? null,
    });

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "no-store",
      },
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Voice preview failed.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
