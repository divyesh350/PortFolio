interface PlatformPulse {
  pg17StoragePct?: number | null;
  activeBrowserSessions?: number;
  mrrInrPaise?: number;
  pendingWaitlist?: number;
  tierBreakdown?: Record<string, number>;
}

export function PlatformPulseWidget({ pulse }: { pulse?: PlatformPulse }) {
  const mrr = pulse?.mrrInrPaise ? Math.round(pulse.mrrInrPaise / 100) : 0;
  return (
    <div className="space-y-3">
      <h3 className="text-2xs tracking-widest text-ink-soft uppercase">
        Platform pulse
      </h3>
      <dl className="grid gap-2 font-mono text-xs text-ink tabular-nums">
        <div className="flex justify-between border-b border-line pb-1">
          <dt className="text-ink-soft">PG17</dt>
          <dd>{pulse?.pg17StoragePct ?? "—"}%</dd>
        </div>
        <div className="flex justify-between border-b border-line pb-1">
          <dt className="text-ink-soft">Browsers</dt>
          <dd>{pulse?.activeBrowserSessions ?? 0}</dd>
        </div>
        <div className="flex justify-between border-b border-line pb-1">
          <dt className="text-ink-soft">MRR (INR)</dt>
          <dd>₹{mrr}</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-ink-soft">Waitlist</dt>
          <dd>{pulse?.pendingWaitlist ?? 0}</dd>
        </div>
      </dl>
    </div>
  );
}
