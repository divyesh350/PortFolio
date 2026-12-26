import { DestinationPreview } from "@/components/jarvis/approvals/destination-preview";

export function ProposalPreview({
  payload,
}: {
  payload?: Record<string, unknown>;
}) {
  if (!payload) return null;
  if (typeof payload.entity === "string")
    return <DestinationPreview payload={payload} />;
  if (typeof payload.body === "string" && payload.to)
    return (
      <div className="mt-2 max-h-52 overflow-auto rounded-md border border-cd-line p-3 text-xs wrap-anywhere whitespace-pre-wrap">
        {payload.body}
      </div>
    );
  if (!Array.isArray(payload.rows)) return null;
  return (
    <div className="mt-2 max-h-56 overflow-auto">
      {Array.isArray(payload.before) && payload.operation === "update" && (
        <div>
          Before
          <pre className="whitespace-pre-wrap">
            {JSON.stringify(payload.before, null, 2)}
          </pre>
        </div>
      )}
      <table className="text-xs">
        <caption className="text-left">Exact Sheet preview</caption>
        <tbody>
          {payload.rows.map(
            (row, i) =>
              Array.isArray(row) && (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td
                      className="border border-cd-line p-2 whitespace-pre-wrap"
                      key={j}
                    >
                      {String(cell)}
                    </td>
                  ))}
                </tr>
              ),
          )}
        </tbody>
      </table>
    </div>
  );
}
