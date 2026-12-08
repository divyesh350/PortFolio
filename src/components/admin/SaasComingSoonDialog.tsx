"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, ArrowRight, RefreshCw } from "lucide-react";

interface SaasComingSoonDialogProps {
  email: string;
  name: string | null;
  avatarUrl: string | null;
  alreadyOptedIn: boolean;
}

export function SaasComingSoonDialog({
  email,
  name,
  avatarUrl,
  alreadyOptedIn,
}: SaasComingSoonDialogProps) {
  const [optedIn, setOptedIn] = useState(alreadyOptedIn);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleConfirmWaitlist() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/waitlist/confirm", {
        method: "POST",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        setError(body.error ?? "Unable to reserve early access.");
        return;
      }
      setOptedIn(true);
    } catch {
      setError("Network error while reserving early access.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mt-6 border border-white/15 bg-black/90 p-5 text-white">
      <div className="mb-3 inline-flex items-center border border-white/20 bg-white/5 px-2.5 py-1 font-mono text-3xs tracking-[0.2em] text-white/80 uppercase">
        PRIVATE PREVIEW • SAAS COMING SOON
      </div>

      <div className="mb-4 flex items-center gap-3 border border-white/10 bg-white/3 px-3 py-2">
        {avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={avatarUrl}
            alt={name ?? email}
            className="size-7 rounded-full border border-white/20 object-cover"
          />
        ) : (
          <div className="flex size-7 items-center justify-center rounded-full border border-white/20 bg-white/10 font-mono text-xs text-white">
            {email.charAt(0).toUpperCase()}
          </div>
        )}
        <div className="min-w-0">
          {name ? (
            <p className="truncate text-xs font-medium text-white">{name}</p>
          ) : null}
          <p className="truncate font-mono text-xs text-white/60">{email}</p>
        </div>
      </div>

      <h2 className="text-lg font-semibold tracking-tight text-white">
        JARVIS SaaS Is Launching Soon
      </h2>
      <p className="mt-2 text-xs/relaxed text-white/70">
        This Command Deck is currently restricted to the workspace owner. We are
        opening public multi-user accounts soon—your Google profile has been
        recorded under our early-access User registry so your workspace, resume
        sync, and AI assistant will be ready on launch.
      </p>

      {error ? (
        <p className="mt-3 border border-white/20 bg-white/5 px-3 py-2 font-mono text-2xs text-white/80">
          {error}
        </p>
      ) : null}

      <div className="mt-5 flex flex-col gap-2.5">
        <button
          type="button"
          onClick={handleConfirmWaitlist}
          disabled={loading || optedIn}
          className="inline-flex w-full items-center justify-center gap-2 border border-white bg-white px-4 py-2.5 font-mono text-xs font-semibold tracking-wider text-black uppercase transition hover:bg-white/90 disabled:cursor-not-allowed disabled:opacity-75"
        >
          {optedIn ? (
            <>
              <Check className="size-3.5" />
              Reserved for Launch
            </>
          ) : loading ? (
            "Reserving..."
          ) : (
            <>
              Notify Me &amp; Reserve Early Access
              <ArrowRight className="size-3.5" />
            </>
          )}
        </button>

        <a
          href="/api/auth/google/login?prompt=select_account"
          className="inline-flex w-full items-center justify-center gap-2 border border-white/20 bg-transparent px-4 py-2.5 font-mono text-xs tracking-wider text-white/80 uppercase transition hover:border-white/40 hover:text-white"
        >
          <RefreshCw className="size-3.5" />
          Switch Google Account
        </a>

        <Link
          href="/"
          className="mt-1 text-center font-mono text-xs tracking-wider text-white/50 uppercase transition hover:text-white"
        >
          Return to Public Portfolio
        </Link>
      </div>
    </div>
  );
}
