"use client";

import { useEffect } from "react";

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
    <div className="mx-auto flex min-h-[60vh] w-full max-w-xl flex-col items-start justify-center gap-4 p-6">
      <p className="text-xs font-medium tracking-widest text-cd-muted uppercase">
        Workspace error
      </p>
      <h1 className="text-2xl font-semibold text-cd-text">
        Unable to load this JARVIS view
      </h1>
      <p className="text-sm text-cd-muted">
        Retry loading the view. Your saved conversations, tasks, and approvals
        are unaffected.
      </p>
      <button
        type="button"
        onClick={reset}
        className="min-h-11 rounded-sm border border-cd-line bg-cd-surface px-4 py-2 text-sm font-medium text-cd-text hover:bg-cd-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cd-text"
      >
        Retry view
      </button>
    </div>
  );
}
