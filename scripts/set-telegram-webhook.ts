/**
 * @file set-telegram-webhook.ts
 * @description Local utility script to configure or inspect the JARVIS Telegram bot webhook.
 *              Never runs during next build.
 *
 * @usage
 * pnpm exec tsx scripts/set-telegram-webhook.ts [optional-app-url]
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import "dotenv/config";

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  const customUrl = process.argv[2];
  const baseUrl =
    customUrl || process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

  if (!token) {
    console.error("❌ Error: TELEGRAM_BOT_TOKEN is not defined in .env");
    process.exit(1);
  }

  if (!secret) {
    console.error("❌ Error: TELEGRAM_WEBHOOK_SECRET is not defined in .env");
    process.exit(1);
  }

  const cleanBase = baseUrl.replace(/\/+$/, "");
  const webhookUrl = `${cleanBase}/api/telegram/webhook`;

  console.log(`Setting Telegram webhook for bot...`);
  console.log(`Target URL: ${webhookUrl}`);
  console.log(
    `Secret Token: ${secret ? "configured (" + secret.length + " chars)" : "none"}`,
  );

  const setRes = await fetch(
    `https://api.telegram.org/bot${token}/setWebhook`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: webhookUrl,
        secret_token: secret,
        allowed_updates: ["message"],
        drop_pending_updates: false,
      }),
    },
  );

  const setResult = (await setRes.json()) as {
    ok: boolean;
    description?: string;
  };

  if (!setResult.ok) {
    console.error(`❌ setWebhook failed:`, setResult.description);
  } else {
    console.log(`✅ setWebhook successful:`, setResult.description || "OK");
  }

  // Verify status via getWebhookInfo
  const infoRes = await fetch(
    `https://api.telegram.org/bot${token}/getWebhookInfo`,
  );
  const infoData = (await infoRes.json()) as { ok: boolean; result?: unknown };
  console.log(
    "Current Webhook Info:",
    JSON.stringify(infoData.result, null, 2),
  );
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
