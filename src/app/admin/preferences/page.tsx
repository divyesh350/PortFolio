/**
 * @file page.tsx
 * @description /admin/preferences — AI behavior preferences, identity settings,
 *              and re-run onboarding wizard.
 *
 * @responsibilities
 * - Load current JarvisSettings behavior prefs from FastAPI (or Prisma fallback).
 * - Mount BehaviorPreferencesMatrix wired to PATCH /api/admin/preferences/behavior.
 * - Surface "Re-run Onboarding" action that sends user to /admin/onboarding?rerun=1.
 *
 * @monochrome All cd-* tokens, zero raw hex / yellow / gold classes.
 */

import { Suspense } from "react";
import { connection } from "next/server";
import Link from "next/link";
import { getSessionForAppRender } from "@/server/auth/session";
import { redirect } from "next/navigation";
import { BehaviorPreferencesPanel } from "@/components/admin/settings/BehaviorPreferencesPanel";
import { getPrisma } from "@/server/db/prisma";
import { resolveAssistantName } from "@/lib/assistant-name";

async function PreferencesContent() {
  await connection();
  const session = await getSessionForAppRender();
  if (!session) redirect("/admin/login");

  const prisma = getPrisma();
  const settings = await prisma.jarvisSettings
    .findFirst({
      where: { id: "default" },
      select: {
        assistantName: true,
        preferredAddress: true,
        aiKeyMode: true,
        behaviorStyleTone: true,
        behaviorWarmth: true,
        behaviorEnthusiasm: true,
        behaviorEmoji: true,
        behaviorVisualAnswers: true,
        behaviorHeadersLists: true,
        browserLaunchDefault: true,
      },
    })
    .catch(() => null);

  const assistantName = resolveAssistantName(settings?.assistantName);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-8 px-4 py-8">
      {/* Header */}
      <header className="space-y-1 border-b border-cd-line pb-5">
        <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
          Preferences
        </p>
        <h1 className="font-display text-2xl font-black tracking-wider text-cd-text uppercase">
          {assistantName} Behavior
        </h1>
        <p className="text-xs text-cd-muted">
          Tune how {assistantName} communicates. Changes take effect on the next
          conversation turn.
        </p>
      </header>

      {/* Behavior matrix panel */}
      <BehaviorPreferencesPanel
        assistantName={assistantName}
        initialPrefs={{
          behaviorStyleTone: settings?.behaviorStyleTone ?? "efficient",
          behaviorWarmth: settings?.behaviorWarmth ?? "default",
          behaviorEnthusiasm: settings?.behaviorEnthusiasm ?? "default",
          behaviorEmoji: settings?.behaviorEmoji ?? "default",
          behaviorVisualAnswers: settings?.behaviorVisualAnswers ?? "default",
          behaviorHeadersLists: settings?.behaviorHeadersLists ?? "default",
          browserLaunchDefault: settings?.browserLaunchDefault ?? "ask",
        }}
      />

      {/* Re-run onboarding */}
      <div className="space-y-2 rounded-sm border border-cd-line bg-cd-surface p-4">
        <p className="text-xs font-medium text-cd-text">
          Re-run full onboarding wizard
        </p>
        <p className="text-xs text-cd-muted">
          Returns you to the 5-stage setup flow. Your existing memories, keys,
          and Life OS data are preserved.
        </p>
        <Link
          href="/admin/onboarding?rerun=1"
          className="inline-block border border-cd-line px-4 py-2 font-mono text-xs tracking-wider text-cd-muted uppercase transition hover:border-cd-text hover:text-cd-text"
        >
          Re-run Onboarding
        </Link>
      </div>
    </div>
  );
}

export default function PreferencesPage() {
  return (
    <div className="admin-command-deck min-h-svh bg-cd-bg text-cd-text">
      <Suspense
        fallback={
          <div className="p-8 font-mono text-xs text-cd-muted">
            Loading preferences…
          </div>
        }
      >
        <PreferencesContent />
      </Suspense>
    </div>
  );
}
