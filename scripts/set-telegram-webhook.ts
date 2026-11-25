/**
 * @file set-telegram-webhook.ts
 * @description Local utility script to configure or inspect the JARVIS Telegram bot webhook.
 *              Resolves bot token and webhook secret from database first, then env fallback.
 *              Never runs during next build.
 *
 * @usage
 * pnpm exec tsx scripts/set-telegram-webhook.ts [optional-app-url]
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import "dotenv/config";
import { resolveTelegramConfig } from "../src/server/jarvis/provider-secret-service";
import { registerTelegramWebhook } from "../src/server/jarvis/telegram-service";

async function main() {
  const { botToken, webhookSecret } = await resolveTelegramConfig();
  const customUrl = process.argv[2];
  const baseUrl =
    customUrl || process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

  if (!botToken) {
    console.error(
      "❌ Error: Telegram bot token is not configured in /admin/settings or .env",
    );
    process.exit(1);
  }

  if (!webhookSecret) {
    console.error(
      "❌ Error: Telegram webhook secret is not configured in /admin/settings or .env",
    );
    process.exit(1);
  }

  const cleanBase = baseUrl.replace(/\/+$/, "");
  const webhookUrl = `${cleanBase}/api/telegram/webhook`;

  console.log(`Setting Telegram webhook for bot...`);
  console.log(`Target URL: ${webhookUrl}`);
  console.log(`Secret Token: configured (${webhookSecret.length} chars)`);

  const result = await registerTelegramWebhook({
    appUrl: baseUrl,
    botToken,
    webhookSecret,
  });

  if (result.registered) {
    console.log(`✅ ${result.message}`);
  } else {
    console.error(`⚠️ ${result.message}`);
  }

  // Verify status via getWebhookInfo
  const infoRes = await fetch(
    `https://api.telegram.org/bot${botToken}/getWebhookInfo`,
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
