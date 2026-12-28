import Link from "next/link";

export default function JarvisNotFound() {
  return (
    <div className="mx-auto flex min-h-[60vh] w-full max-w-xl flex-col items-start justify-center gap-4 p-6">
      <p className="text-xs font-medium tracking-widest text-cd-muted uppercase">
        404
      </p>
      <h1 className="text-2xl font-semibold text-cd-text">Page not found</h1>
      <p className="text-sm text-cd-muted">
        That JARVIS workspace route does not exist.
      </p>
      <Link
        href="/today"
        className="inline-flex min-h-11 items-center rounded-sm border border-cd-line bg-cd-surface px-4 py-2 text-sm font-medium text-cd-text hover:bg-cd-surface-2"
      >
        Return to Today
      </Link>
    </div>
  );
}
