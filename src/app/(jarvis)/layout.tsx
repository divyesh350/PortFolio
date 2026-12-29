/**
 * @file layout.tsx
 * @description Root layout for JARVIS Platform (`jarvis.mezudion.com`).
 *              Supports temporary runtime presentation-only shell switching
 *              (`jv_shell` cookie: `spatial` | `legacy`) while keeping shared
 *              providers, SSE, AgentInbox, and MediaPlayerBar mounted once.
 *              Wraps `cookies()` inside `<Suspense>` for Next.js 16 Cache Components.
 */

import type { Metadata } from "next";
import { Suspense } from "react";
import { cookies } from "next/headers";
import { commandDeckFontClasses } from "@/lib/design/fonts";
import {
  OPAQUE_COOKIE_NAME,
  SHELL_COOKIE_NAME,
  THEME_COOKIE_NAME,
  buildPrePaintThemeScript,
  resolveOpaquePref,
  resolveShellMode,
  resolveThemePref,
} from "@/lib/jarvis/shell-mode";
import { AgentInbox } from "@/components/jarvis/agent-inbox";
import { MediaPlayerBar } from "@/components/jarvis/media-player-bar";
import { JarvisProviders } from "@/components/jarvis/providers";
import { SpatialShellProvider } from "@/components/jarvis/spatial/spatial-shell-provider";

export const metadata: Metadata = {
  title: "JARVIS Platform | Divyesh Bakaraniya",
  description: "Personal AI Assistant Platform",
};

async function JarvisShellBoundary({
  children,
}: {
  children: React.ReactNode;
}) {
  const store = await cookies();
  const shellMode = resolveShellMode(null, store.get(SHELL_COOKIE_NAME)?.value);
  const themePref = resolveThemePref(store.get(THEME_COOKIE_NAME)?.value);
  const opaqueMode = resolveOpaquePref(store.get(OPAQUE_COOKIE_NAME)?.value);

  if (shellMode === "spatial") {
    return (
      <div
        id="jarvis-spatial-root"
        data-shell="spatial"
        data-theme-pref={themePref}
        data-theme={themePref === "light" ? "light" : "dark"}
        data-opaque={opaqueMode ? "true" : "false"}
        suppressHydrationWarning
        className={`${commandDeckFontClasses} jarvis-spatial min-h-screen bg-jv-bg text-jv-ink antialiased`}
      >
        <script
          dangerouslySetInnerHTML={{ __html: buildPrePaintThemeScript() }}
        />
        <SpatialShellProvider
          initialThemePref={themePref}
          initialOpaqueMode={opaqueMode}
        >
          {children}
          <AgentInbox />
          <MediaPlayerBar />
        </SpatialShellProvider>
      </div>
    );
  }

  return (
    <div
      data-shell="legacy"
      className={`${commandDeckFontClasses} admin-command-deck min-h-screen bg-cd-bg text-cd-text antialiased`}
    >
      {children}
      <AgentInbox />
      <MediaPlayerBar />
    </div>
  );
}

export default function JarvisRootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <JarvisProviders>
      <Suspense
        fallback={
          <div
            className={`${commandDeckFontClasses} admin-command-deck min-h-screen bg-cd-bg text-cd-text antialiased`}
          />
        }
      >
        <JarvisShellBoundary>{children}</JarvisShellBoundary>
      </Suspense>
    </JarvisProviders>
  );
}
