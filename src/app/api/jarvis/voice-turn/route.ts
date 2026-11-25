/**
 * @file route.ts
 * @description Admin-only serverless live voice turn endpoint.
 *              Transcribes uploaded audio/webm via Groq Whisper, runs chat-service
 *              with `voiceMode: true` (including tools, proposals, and approval gate),
 *              and streams ElevenLabs `pcm_24000` chunks or falls back to Edge MP3.
 *
 * @responsibilities
 * - Verify admin JWT session via requireAdminSession().
 * - Transcribe browser audio recording via Groq Whisper.
 * - Execute shared handleTestChatSubmission(..., { voiceMode: true }).
 * - Stream ElevenLabs PCM_24000 audio chunks or return Edge-TTS MP3 fallback.
 * - Emit ASCII-safe response headers carrying transcript, reply, and mutatedDomains.
 *
 * @dependencies
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/chat-service.ts: handleTestChatSubmission
 * - src/server/jarvis/voice-service.ts: transcribeAudio, synthesizeSelectedLiveAudio
 *
 * @usedBy
 * - src/components/admin/jarvis/voice-orb.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { handleTestChatSubmission } from "@/server/jarvis/chat-service";
import {
  synthesizeSelectedLiveAudio,
  transcribeAudio,
} from "@/server/jarvis/voice-service";

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const contentType = req.headers.get("content-type") || "";

  // Replay path for "Past" chip when client has not cached audio yet
  if (contentType.includes("application/json")) {
    try {
      const body = (await req.json()) as { replayText?: string };
      const replayText = body.replayText?.trim();
      if (!replayText) {
        return NextResponse.json(
          { error: "replayText is required." },
          { status: 400 },
        );
      }

      const audioResult = await synthesizeSelectedLiveAudio(replayText);
      const headers = new Headers({
        "Cache-Control": "no-store",
        "X-Jarvis-Audio-Format": audioResult.format,
        "X-Jarvis-Voice-Provider": audioResult.provider,
        "X-Jarvis-Assistant-Reply": encodeURIComponent(replayText),
        "X-Jarvis-Mutated-Domains": "[]",
        "X-Jarvis-Has-Proposals": "false",
      });

      if (audioResult.format === "pcm_24000") {
        headers.set("Content-Type", "audio/pcm; rate=24000; encoding=s16le");
        return new Response(audioResult.stream, { status: 200, headers });
      }

      headers.set("Content-Type", "audio/mpeg");
      return new Response(new Uint8Array(audioResult.buffer), {
        status: 200,
        headers,
      });
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error
              ? err.message
              : "Failed to synthesize replay audio.",
        },
        { status: 500 },
      );
    }
  }

  try {
    const formData = await req.formData();
    const audioFile = formData.get("audio");

    if (!(audioFile instanceof Blob) || audioFile.size === 0) {
      return NextResponse.json(
        { error: "Audio recording is required." },
        { status: 400 },
      );
    }

    const arrayBuffer = await audioFile.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const filename =
      "name" in audioFile && typeof audioFile.name === "string"
        ? audioFile.name
        : "voice-turn.webm";
    const mimeType = audioFile.type || "audio/webm";

    const transcript = await transcribeAudio(buffer, filename, mimeType);
    if (!transcript) {
      return NextResponse.json(
        { error: "No clear speech detected. Please try again." },
        { status: 400 },
      );
    }

    const chatResult = await handleTestChatSubmission(transcript, {
      voiceMode: true,
    });
    const audioResult = await synthesizeSelectedLiveAudio(chatResult.reply);

    const headers = new Headers({
      "Cache-Control": "no-store",
      "X-Jarvis-User-Transcript": encodeURIComponent(transcript),
      "X-Jarvis-Assistant-Reply": encodeURIComponent(chatResult.reply),
      "X-Jarvis-Assistant-Message-Id": chatResult.assistantMessageId,
      "X-Jarvis-Mutated-Domains": JSON.stringify(
        chatResult.mutatedDomains ?? [],
      ),
      "X-Jarvis-Has-Proposals": String(
        (chatResult.createdProposals?.length ?? 0) > 0,
      ),
      "X-Jarvis-Voice-Provider": audioResult.provider,
      "X-Jarvis-Audio-Format": audioResult.format,
    });

    if (audioResult.format === "pcm_24000") {
      headers.set("Content-Type", "audio/pcm; rate=24000; encoding=s16le");
      return new Response(audioResult.stream, { status: 200, headers });
    }

    headers.set("Content-Type", "audio/mpeg");
    return new Response(new Uint8Array(audioResult.buffer), {
      status: 200,
      headers,
    });
  } catch (err) {
    console.error("[JARVIS VoiceTurn] Failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Voice turn processing failed.",
      },
      { status: 500 },
    );
  }
}
