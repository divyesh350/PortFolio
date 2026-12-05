/**
 * @file route.ts
 * @description Admin API endpoint (`/api/admin/browser/logins/[site]`) handling
 *              interactive login wizard launch/verification, AES-256-GCM 24h Session
 *              Vault cookie import, connection tests, and revocation. Enforces admin
 *              password re-authentication on sensitive Vault mutations.
 *
 * @responsibilities
 * - Validate `[site]` against `BROWSER_SITES`.
 * - Enforce `verifyAdminReauthPassword` on `import_vault`, `test`, and `revoke`.
 * - Never return plaintext cookies or persist live URLs to Postgres.
 *
 * @dependencies
 * - next/server, zod
 * - src/server/auth/session: requireAdminSession
 * - src/server/auth/reauth: verifyAdminReauthPassword
 * - src/server/jarvis/browser/constants: BROWSER_SITES
 * - src/server/jarvis/browser/site-login-service
 * - src/server/jarvis/browser/session-vault-service: saveVaultEntry
 *
 * @usedBy
 * - src/components/admin/settings/browser-logins-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAdminReauthPassword } from "@/server/auth/reauth";
import { requireAdminSession } from "@/server/auth/session";
import {
  BROWSER_SITES,
  type BrowserSiteId,
} from "@/server/jarvis/browser/constants";
import { saveVaultEntry } from "@/server/jarvis/browser/session-vault-service";
import {
  listSiteConnections,
  revokeSiteConnection,
  startInteractiveLoginWizard,
  testSiteConnection,
  verifyWizardLogin,
} from "@/server/jarvis/browser/site-login-service";

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("start_wizard"),
    accountLabel: z.string().trim().max(80).optional(),
  }),
  z.object({
    action: z.literal("verify_wizard"),
    accountLabel: z.string().trim().max(80).optional(),
  }),
  z.object({
    action: z.literal("import_vault"),
    adminPassword: z.string().min(1),
    cookiesJson: z.string().min(2),
    accountLabel: z.string().trim().max(80).optional(),
  }),
  z.object({
    action: z.literal("test"),
    adminPassword: z.string().min(1),
  }),
  z.object({
    action: z.literal("revoke"),
    adminPassword: z.string().min(1),
  }),
]);

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ site: string }> },
): Promise<NextResponse> {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { site } = await context.params;
  if (!BROWSER_SITES.includes(site as BrowserSiteId)) {
    return NextResponse.json({ error: "Unknown site." }, { status: 400 });
  }
  const siteId = site as BrowserSiteId;

  const parsed = actionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid login payload." },
      { status: 400 },
    );
  }

  try {
    const data = parsed.data;
    if (
      data.action === "import_vault" ||
      data.action === "test" ||
      data.action === "revoke"
    ) {
      const reauthOk = await verifyAdminReauthPassword(
        data.adminPassword,
        session.email,
      );
      if (!reauthOk) {
        return NextResponse.json(
          { error: "Admin password confirmation failed." },
          { status: 403 },
        );
      }
    }

    if (data.action === "start_wizard") {
      const wizard = await startInteractiveLoginWizard({
        site: siteId,
        accountLabel: data.accountLabel,
      });
      const connections = await listSiteConnections();
      return NextResponse.json({ ok: true, wizard, connections });
    }

    if (data.action === "verify_wizard") {
      const result = await verifyWizardLogin({
        site: siteId,
        accountLabel: data.accountLabel,
      });
      const connections = await listSiteConnections();
      return NextResponse.json({ ok: result.verified, result, connections });
    }

    if (data.action === "import_vault") {
      let cookies: unknown;
      try {
        cookies = JSON.parse(data.cookiesJson);
      } catch {
        return NextResponse.json(
          { error: "Invalid JSON cookie export." },
          { status: 400 },
        );
      }
      if (!Array.isArray(cookies)) {
        return NextResponse.json(
          { error: "Cookie export must be a JSON array." },
          { status: 400 },
        );
      }
      const saved = await saveVaultEntry({
        site: siteId,
        cookies,
        accountLabel: data.accountLabel,
      });
      const connections = await listSiteConnections();
      return NextResponse.json({ ok: true, saved, connections });
    }

    if (data.action === "test") {
      const result = await testSiteConnection(siteId);
      const connections = await listSiteConnections();
      return NextResponse.json({ ok: result.ok, result, connections });
    }

    await revokeSiteConnection(siteId);
    const connections = await listSiteConnections();
    return NextResponse.json({ ok: true, connections });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Portal login operation failed.",
      },
      { status: 400 },
    );
  }
}
