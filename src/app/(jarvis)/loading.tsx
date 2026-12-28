export default function JarvisLoading() {
  return (
    <div
      className="mx-auto flex w-full max-w-[1680px] flex-col gap-4 p-6"
      aria-busy="true"
      aria-live="polite"
    >
      <div className="h-8 w-48 animate-pulse rounded-sm bg-cd-line/40" />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="h-44 animate-pulse rounded-lg border border-cd-line bg-cd-surface/40" />
        <div className="h-44 animate-pulse rounded-lg border border-cd-line bg-cd-surface/40" />
        <div className="h-44 animate-pulse rounded-lg border border-cd-line bg-cd-surface/40" />
      </div>
    </div>
  );
}
