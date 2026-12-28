/**
 * @file layout.tsx
 * @description Root layout for JARVIS Platform (`jarvis.mezudion.com`).
 */

import type { Metadata } from "next";
import { commandDeckFontClasses } from "@/lib/design/fonts";
import { AgentInbox } from "@/components/jarvis/agent-inbox";
import { MediaPlayerBar } from "@/components/jarvis/media-player-bar";
import { JarvisProviders } from "@/components/jarvis/providers";

export const metadata: Metadata = {
  title: "JARVIS Platform | Divyesh Bakaraniya",
  description: "Personal AI Assistant Platform",
};

export default function JarvisRootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <JarvisProviders>
      <div
        className={`${commandDeckFontClasses} admin-command-deck min-h-screen bg-cd-bg text-cd-text antialiased`}
      >
        {children}
        <AgentInbox />
        <MediaPlayerBar />
      </div>
    </JarvisProviders>
  );
}
