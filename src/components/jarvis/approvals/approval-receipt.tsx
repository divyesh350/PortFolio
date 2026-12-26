"use client";

import type { ReadbackResult } from "./use-approval-readback";

export function ApprovalReceipt({
  title,
  destination,
  entity,
  readback,
  onRetryRefresh,
}: {
  title: string;
  destination: string;
  entity?: string;
  readback: ReadbackResult;
  onRetryRefresh: () => void;
}) {
  return (
    <div className="mt-2 rounded-lg border border-cd-line px-3 py-2 text-xs">
      <p className="font-medium text-cd-text">
        {readback.status === "differences"
          ? "Saved with differences"
          : readback.status === "refresh-failed"
            ? "Saved · Unable to refresh"
            : readback.status === "unavailable"
              ? "Saved · Verification unavailable"
              : readback.status === "matched"
                ? `Verified · ${title}`
                : `Saved · ${title}`}
      </p>
      {readback.status === "differences" ? (
        <ul className="mt-2 space-y-1 text-cd-muted">
          {readback.diffs.map((diff) => (
            <li key={diff.field}>
              {diff.field}: preview {String(diff.preview ?? "Empty")} · saved{" "}
              {String(diff.saved ?? "Empty")}
            </li>
          ))}
        </ul>
      ) : null}
      {readback.status === "refresh-failed" ? (
        <button
          type="button"
          className="mt-2 min-h-11 underline"
          onClick={onRetryRefresh}
        >
          Retry refresh
        </button>
      ) : (
        <a className="underline" href={destination}>
          {entity === "task" ? "Open task" : "Open destination"}
        </a>
      )}
    </div>
  );
}
