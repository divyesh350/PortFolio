import { Suspense } from "react";
import { connection } from "next/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PrivacySupportPanel } from "@/components/admin/privacy/PrivacySupportPanel";
import { getSessionForAppRender } from "@/server/auth/session";

async function PrivacyContent() {
  await connection();
  const session = await getSessionForAppRender();
  if (!session) redirect("/admin/login");

  return (
    <div className="min-h-screen bg-cd-bg text-cd-text">
      <div className="mx-auto w-full max-w-3xl space-y-8 px-4 py-8">
        <header className="space-y-1 border-b border-cd-line pb-5">
          <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
            Privacy & support
          </p>
          <h1 className="font-display text-2xl font-black tracking-wider uppercase">
            Your data & consent
          </h1>
          <p className="text-xs text-cd-muted">
            Export, delete, and support-access controls for your JARVIS
            workspace.
          </p>
        </header>

        <PrivacySupportPanel />

        <p className="text-3xs text-cd-muted">
          <Link href="/admin/chat" className="underline underline-offset-2">
            Back to Command Deck
          </Link>
        </p>
      </div>
    </div>
  );
}

export default function PrivacyPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-cd-bg text-cd-text">
          <div className="mx-auto w-full max-w-3xl px-4 py-8 font-mono text-xs text-cd-muted">
            Loading privacy settings…
          </div>
        </div>
      }
    >
      <PrivacyContent />
    </Suspense>
  );
}
