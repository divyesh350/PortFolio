/**
 * @file layout.tsx
 * @description Root layout for `/admin/**` mounting Command Deck fonts (`Geist`, `Geist_Mono`,
 *              `Instrument_Serif`) with all design tokens centralized in `src/app/globals.css`.
 *
 * @dependencies
 * - src/lib/design/fonts: commandDeckFontClasses
 *
 * @usedBy
 * - Next.js App Router (/admin/*)
 *
 * @author Divyesh
 * @created 2026-12-02
 */

import { Suspense } from "react";
import { connection } from "next/server";
import { AssistantNameProvider } from "@/context/assistant-name-context";
import {
  DEFAULT_ASSISTANT_NAME,
  resolveAssistantName,
} from "@/lib/assistant-name";
import { commandDeckFontClasses } from "@/lib/design/fonts";
import { getJarvisSettings } from "@/server/jarvis/voice-settings-repository";

async function AdminAssistantNameBoundary({
  children,
}: {
  children: React.ReactNode;
}) {
  await connection();
  const settings = await getJarvisSettings().catch(() => null);
  const assistantName = resolveAssistantName(settings);
  return (
    <AssistantNameProvider initialAssistantName={assistantName}>
      {children}
    </AssistantNameProvider>
  );
}

export default function AdminRootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className={commandDeckFontClasses}>
      <Suspense
        fallback={
          <AssistantNameProvider initialAssistantName={DEFAULT_ASSISTANT_NAME}>
            <div className="min-h-svh bg-cd-bg" />
          </AssistantNameProvider>
        }
      >
        <AdminAssistantNameBoundary>{children}</AdminAssistantNameBoundary>
      </Suspense>
    </div>
  );
}
