interface FleetRow {
  id: string;
  tenantId: string;
  site: string;
  status: string;
  startedAt: string;
}

export function BrowserFleetWidget({ fleet }: { fleet: FleetRow[] }) {
  return (
    <div className="space-y-3">
      <h3 className="text-2xs tracking-widest text-ink-soft uppercase">
        Browser fleet
      </h3>
      <ul className="space-y-2 text-xs text-ink">
        {fleet.length === 0 ? (
          <li className="text-ink-soft">No active sessions</li>
        ) : (
          fleet.map((row) => (
            <li
              key={row.id}
              className="flex justify-between gap-2 border-b border-line pb-1 font-mono tabular-nums"
            >
              <span className="truncate">{row.site}</span>
              <span className="text-ink-soft">{row.status}</span>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}
