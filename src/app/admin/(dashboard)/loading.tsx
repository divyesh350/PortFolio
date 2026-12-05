/**
 * @file loading.tsx
 * @description Quiet pending state for dashboard routes under /admin/(dashboard).
 *              Keeps the left rail stationary and interactive while only the page slot streams in.
 *
 * @responsibilities
 * - Render a minimal Stark-styled skeleton matching PageHeader and primary panel rhythm.
 * - Respect prefers-reduced-motion and avoid noisy live-region announcements.
 *
 * @dependencies
 * - None (pure CSS tokens from src/app/globals.css)
 *
 * @usedBy
 * - Next.js App Router (/admin/*)
 *
 * @author Divyesh
 * @created 2026-11-25
 */

export default function AdminDashboardLoading() {
  return (
    <div
      className="space-y-6"
      aria-busy="true"
      aria-label="Loading dashboard content"
    >
      <progress aria-label="Loading dashboard view" className="sr-only" />

      {/* Header skeleton */}
      <div className="mb-6 animate-pulse space-y-2.5 border-b border-line pb-4 motion-reduce:animate-none">
        <div className="h-3 w-24 rounded-sm border border-line/50 bg-surface" />
        <div className="h-8 w-44 rounded-sm border border-line/60 bg-surface" />
        <div className="h-4 w-80 max-w-full rounded-sm border border-line/40 bg-surface/70" />
      </div>

      {/* Primary panel skeleton */}
      <div className="animate-pulse space-y-4 rounded-lg border border-line/60 bg-surface/40 p-5 motion-reduce:animate-none sm:p-6">
        <div className="flex items-center justify-between border-b border-line/40 pb-3">
          <div className="h-4 w-48 rounded-sm bg-surface/80" />
          <div className="h-3 w-28 rounded-sm bg-surface/60" />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="h-20 rounded-sm border border-line/40 bg-surface/50" />
          <div className="h-20 rounded-sm border border-line/40 bg-surface/50" />
          <div className="h-20 rounded-sm border border-line/40 bg-surface/50" />
          <div className="h-20 rounded-sm border border-line/40 bg-surface/50" />
        </div>
      </div>

      {/* Secondary panel skeleton */}
      <div className="animate-pulse space-y-3 rounded-lg border border-line/40 bg-surface/25 p-5 motion-reduce:animate-none">
        <div className="h-4 w-40 rounded-sm bg-surface/60" />
        <div className="h-28 rounded-sm border border-line/30 bg-surface/40" />
      </div>
    </div>
  );
}
