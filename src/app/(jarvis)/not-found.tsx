/**
 * @file not-found.tsx
 * @description Shared JARVIS 404 route state with clear recovery navigation.
 */

import Link from "next/link";

export default function JarvisNotFound() {
  return (
    <div className="mx-auto flex min-h-[60vh] w-full max-w-xl flex-col items-start justify-center gap-4 p-6">
      <p className="font-mono text-xs font-medium tracking-widest text-cd-muted uppercase">
        404 · Not found
      </p>
      <h1 className="text-2xl font-semibold text-cd-text">Page not found</h1>
      <p className="text-sm text-cd-muted">
        That JARVIS workspace route does not exist.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Link
          href="/today"
          className="inline-flex min-h-11 items-center rounded-full bg-cd-btn-bg px-5 text-sm font-medium text-cd-btn-ink no-underline hover:bg-cd-btn-bg-hover"
        >
          Return to Today
        </Link>
        <Link
          href="/tasks"
          className="inline-flex min-h-11 items-center rounded-full border border-cd-line bg-cd-surface px-5 text-sm font-medium text-cd-text no-underline hover:bg-cd-surface-2"
        >
          Agent runs
        </Link>
      </div>
    </div>
  );
}
