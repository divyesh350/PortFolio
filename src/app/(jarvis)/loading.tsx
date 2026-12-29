/**
 * @file loading.tsx
 * @description Shared JARVIS route loading skeleton using reserved geometry and
 *              semantic tokens compatible with both Spatial and Legacy shells.
 *              Animation respects prefers-reduced-motion automatically.
 */

export default function JarvisLoading() {
  return (
    <div
      className="mx-auto flex w-full max-w-[1680px] flex-col gap-4 p-4 md:p-6"
      aria-busy="true"
      aria-live="polite"
      role="status"
    >
      <span className="sr-only">Loading workspace…</span>
      <div className="h-8 w-48 animate-pulse rounded-lg bg-cd-line/40" />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="h-44 animate-pulse rounded-2xl border border-cd-line bg-cd-surface/60" />
        <div className="h-44 animate-pulse rounded-2xl border border-cd-line bg-cd-surface/60" />
        <div className="h-44 animate-pulse rounded-2xl border border-cd-line bg-cd-surface/60" />
      </div>
    </div>
  );
}
