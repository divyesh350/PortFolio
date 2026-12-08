"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, RefreshCw, X } from "lucide-react";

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
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [isOpen, setIsOpen] = useState(true);
  const [optedIn, setOptedIn] = useState(alreadyOptedIn);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      dialog.setAttribute("closedby", "any");
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || "closedBy" in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      );
    };

    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        setIsOpen(false);
      }
      pressedOutside = false;
    };

    dialog.addEventListener("pointerdown", onPointerDown);
    dialog.addEventListener("pointerup", onPointerUp);
    return () => {
      dialog.removeEventListener("pointerdown", onPointerDown);
      dialog.removeEventListener("pointerup", onPointerUp);
    };
  }, []);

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
    <>
      <div className="mt-4 flex items-center justify-between gap-3 rounded-sm border border-cd-line-strong bg-cd-surface-2 px-3.5 py-2.5 text-xs text-cd-text">
        <div className="min-w-0">
          <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
            Private Preview · {email}
          </p>
          <p className="mt-0.5 truncate text-xs text-cd-muted">
            {optedIn
              ? "Reserved for JARVIS SaaS launch access."
              : "JARVIS SaaS is launching soon."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className="shrink-0 cursor-pointer border border-cd-line-strong bg-cd-surface px-2.5 py-1 font-mono text-3xs tracking-wider text-cd-text uppercase transition hover:border-cd-text"
        >
          View Notice
        </button>
      </div>

      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        onCancel={(e) => {
          e.preventDefault();
          setIsOpen(false);
        }}
        onClose={() => setIsOpen(false)}
        className="m-auto w-[min(92vw,28rem)] rounded-lg border border-cd-line-strong bg-cd-surface p-0 text-cd-text shadow-2xl backdrop:bg-black/80 backdrop:backdrop-blur-xs"
      >
        <div className="relative p-6">
          <button
            type="button"
            aria-label="Close modal"
            onClick={() => setIsOpen(false)}
            className="absolute top-4 right-4 cursor-pointer rounded-sm p-1.5 text-cd-muted transition hover:bg-cd-surface-2 hover:text-cd-text"
          >
            <X className="size-4" aria-hidden="true" />
          </button>

          <div className="mb-3 inline-flex items-center border border-cd-line-strong bg-cd-surface-2 px-2.5 py-1 font-mono text-3xs tracking-eyebrow text-cd-text uppercase">
            PRIVATE PREVIEW • SAAS COMING SOON
          </div>

          <div className="mb-4 flex items-center gap-3 rounded-sm border border-cd-line bg-cd-bg px-3 py-2">
            {avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={avatarUrl}
                alt={name ?? email}
                className="size-8 rounded-full border border-cd-line-strong object-cover"
              />
            ) : (
              <div className="flex size-8 items-center justify-center rounded-full border border-cd-line-strong bg-cd-surface-2 font-mono text-xs text-cd-text">
                {email.charAt(0).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              {name ? (
                <p className="truncate text-xs font-medium text-cd-text">
                  {name}
                </p>
              ) : null}
              <p className="truncate font-mono text-xs text-cd-muted">
                {email}
              </p>
            </div>
          </div>

          <h2
            id={titleId}
            className="text-lg font-semibold tracking-tight text-cd-text"
          >
            JARVIS SaaS Is Launching Soon
          </h2>
          <p className="mt-2 text-xs/relaxed text-cd-muted">
            This Command Deck is currently restricted to the workspace owner. We
            are opening public multi-user accounts soon—your Google profile has
            been recorded under our early-access User registry so your
            workspace, resume sync, and AI assistant will be ready on launch.
          </p>

          {error ? (
            <p
              role="alert"
              className="mt-3 border border-cd-bad/40 bg-cd-bad/10 px-3 py-2 font-mono text-2xs text-cd-bad"
            >
              {error}
            </p>
          ) : null}

          <div className="mt-5 flex flex-col gap-2.5">
            <button
              type="button"
              autoFocus
              onClick={handleConfirmWaitlist}
              disabled={loading || optedIn}
              className="inline-flex min-h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-sm border border-cd-btn-bg bg-cd-btn-bg px-4 py-2.5 font-mono text-xs font-semibold tracking-wider text-cd-btn-ink uppercase transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-75"
            >
              {optedIn ? (
                <>
                  <Check className="size-3.5" aria-hidden="true" />
                  Reserved for Launch
                </>
              ) : loading ? (
                "Reserving..."
              ) : (
                <>
                  Notify Me &amp; Reserve Early Access
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </>
              )}
            </button>

            <a
              href="/api/auth/google/login?prompt=select_account"
              className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-sm border border-cd-line-strong bg-transparent px-4 py-2.5 font-mono text-xs tracking-wider text-cd-text uppercase transition hover:bg-cd-surface-2"
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              Switch Google Account
            </a>

            <Link
              href="/"
              className="mt-1 py-1 text-center font-mono text-xs tracking-wider text-cd-muted uppercase transition hover:text-cd-text"
            >
              Return to Public Portfolio
            </Link>
          </div>
        </div>
      </dialog>
    </>
  );
}
