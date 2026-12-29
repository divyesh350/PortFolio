"use client";

/**
 * @file error.tsx
 * @description Shared JARVIS route error boundary preserving safe navigation
 *              to Today during partial outages.
 */

import Link from "next/link";
import { useEffect } from "react";
import { AlertCircle, RotateCcw } from "lucide-react";

export default function JarvisError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("JARVIS route error:", error.digest ?? error.message);
  }, [error]);

  return (
    <div
      role="alert"
      className="mx-auto flex min-h-[60vh] w-full max-w-xl flex-col items-start justify-center gap-4 p-6"
    >
      <div className="flex items-center gap-2 text-cd-bad">
        <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
        <span className="font-mono text-xs font-medium tracking-widest uppercase">
          Workspace error
        </span>
      </div>
      <h1 className="text-2xl font-semibold text-cd-text">
        Unable to load this JARVIS view
      </h1>
      <p className="text-sm text-cd-muted">
        Retry loading the view. Your saved conversations, tasks, and approvals
        are unaffected.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={reset}
          className="inline-flex min-h-11 items-center gap-2 rounded-full bg-cd-btn-bg px-5 text-sm font-medium text-cd-btn-ink hover:bg-cd-btn-bg-hover"
        >
          <RotateCcw className="size-4" aria-hidden="true" />
          Retry view
        </button>
        <Link
          href="/today"
          className="inline-flex min-h-11 items-center rounded-full border border-cd-line bg-cd-surface px-5 text-sm font-medium text-cd-text no-underline hover:bg-cd-surface-2"
        >
          Return to Today
        </Link>
      </div>
    </div>
  );
}
