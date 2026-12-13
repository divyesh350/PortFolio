interface Funnel {
  totalTenants?: number;
  pendingWaitlist?: number;
  tierBreakdown?: Record<string, number>;
}

export function TenantFunnelWidget({ funnel }: { funnel?: Funnel }) {
  const tiers = funnel?.tierBreakdown ?? {};
  return (
    <div className="space-y-3">
      <h3 className="text-2xs tracking-widest text-ink-soft uppercase">
        Tenant funnel
      </h3>
      <p className="font-mono text-sm text-ink tabular-nums">
        {funnel?.totalTenants ?? 0} tenants · {funnel?.pendingWaitlist ?? 0}{" "}
        pending invites
      </p>
      <div className="flex flex-wrap gap-2 text-2xs uppercase">
        {Object.entries(tiers).map(([tier, count]) => (
          <span
            key={tier}
            className="rounded-sm border border-line px-2 py-1 font-mono tabular-nums"
          >
            {tier} {count}
          </span>
        ))}
      </div>
    </div>
  );
}
