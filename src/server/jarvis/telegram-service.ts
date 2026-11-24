/**
 * @file telegram-service.ts
 * @description Outbound and inbound Telegram Bot API client for JARVIS.
 *              Sends text messages, voice notes, and downloads voice attachments.
 *
 * @responsibilities
 * - Send markdown / plain-text messages to authenticated Telegram chats.
 * - Send synthesized MP3 voice messages via sendVoice.
 * - Download voice audio attachments via getFile and bot file download URL.
 *
 * @dependencies
 * - native fetch & FormData
 *
 * @usedBy
 * - src/app/api/telegram/webhook/route.ts
 * - src/server/jarvis/briefing-dispatcher.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

function getBotToken(): string | null {
  return process.env.TELEGRAM_BOT_TOKEN?.trim() || null;
}

/**
 * Sends a text message to a specified Telegram chat.
 * Attempts Markdown formatting first, falling back to plain text if parsing fails.
 */
export async function sendTelegramMessage(
  chatId: string | number,
  text: string,
): Promise<{ ok: boolean; messageId?: number; error?: string }> {
  const token = getBotToken();
  if (!token) {
    console.warn(
      "[TelegramService] TELEGRAM_BOT_TOKEN not configured; skipping sendMessage.",
    );
    return { ok: false, error: "missing_token" };
  }
  const url = `https://api.telegram.org/bot${token}/sendMessage`;

  // First try with Markdown
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "Markdown",
      }),
    });

    const data = (await res.json()) as {
      ok: boolean;
      result?: { message_id: number };
    };
    if (data.ok) {
      return { ok: true, messageId: data.result?.message_id };
    }
  } catch {
    // ignore and fallback
  }

  // Fallback to plain text without parse_mode
  const fallbackRes = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
    }),
  });

  const fallbackData = (await fallbackRes.json()) as {
    ok: boolean;
    result?: { message_id: number };
    description?: string;
  };

  if (!fallbackData.ok) {
    throw new Error(
      `Telegram sendMessage failed: ${fallbackData.description || "Unknown error"}`,
    );
  }

  return { ok: true, messageId: fallbackData.result?.message_id };
}

/**
 * Sends an audio voice note to a specified Telegram chat.
 */
export async function sendTelegramVoice(
  chatId: string | number,
  audioBuffer: Buffer,
  caption?: string,
): Promise<{ ok: boolean; messageId?: number; error?: string }> {
  const token = getBotToken();
  if (!token) {
    console.warn(
      "[TelegramService] TELEGRAM_BOT_TOKEN not configured; skipping sendVoice.",
    );
    return { ok: false, error: "missing_token" };
  }
  const url = `https://api.telegram.org/bot${token}/sendVoice`;

  const formData = new FormData();
  formData.append("chat_id", String(chatId));

  const audioBlob = new Blob([new Uint8Array(audioBuffer)], {
    type: "audio/mpeg",
  });
  formData.append("voice", audioBlob, "jarvis_voice.mp3");

  if (caption) {
    formData.append("caption", caption.slice(0, 1024));
  }

  const res = await fetch(url, {
    method: "POST",
    body: formData,
  });

  const data = (await res.json()) as {
    ok: boolean;
    result?: { message_id: number };
    description?: string;
  };

  if (!data.ok) {
    throw new Error(
      `Telegram sendVoice failed: ${data.description || "Unknown error"}`,
    );
  }

  return { ok: true, messageId: data.result?.message_id };
}

/**
 * Downloads a file attachment (such as an audio voice note) from Telegram servers.
 */
export async function downloadTelegramFile(fileId: string): Promise<Buffer> {
  const token = getBotToken();

  // 1. Resolve file path from fileId
  const getFileUrl = `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`;
  const getFileRes = await fetch(getFileUrl);
  const getFileData = (await getFileRes.json()) as {
    ok: boolean;
    result?: { file_path: string };
    description?: string;
  };

  if (!getFileData.ok || !getFileData.result?.file_path) {
    throw new Error(
      `Failed to resolve Telegram file path: ${getFileData.description || "Missing file_path"}`,
    );
  }

  const filePath = getFileData.result.file_path;

  // 2. Download the binary stream
  const downloadUrl = `https://api.telegram.org/file/bot${token}/${filePath}`;
  const downloadRes = await fetch(downloadUrl);

  if (!downloadRes.ok) {
    throw new Error(
      `Failed to download file from Telegram (${downloadRes.status}): ${downloadUrl}`,
    );
  }

  const arrayBuffer = await downloadRes.arrayBuffer();
  return Buffer.from(arrayBuffer);
}
