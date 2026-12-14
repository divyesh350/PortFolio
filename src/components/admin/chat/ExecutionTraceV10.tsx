"use client";

import type { ExecutionTraceStep } from "@/server/jarvis/graph/state";

interface ExecutionTraceV10Props {
  steps: ExecutionTraceStep[];
  isStreaming?: boolean;
  totalLatencyMs?: number;
  specialist?: string;
  model?: string;
  className?: string;
}

function formatLatency(ms?: number): string | null {
  if (typeof ms !== "number" || ms <= 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function ExecutionTraceV10({
  steps,
  isStreaming = false,
  totalLatencyMs,
  specialist,
  model,
  className,
}: ExecutionTraceV10Props) {
  if (!steps || steps.length === 0) return null;

  const computedTotalMs =
    totalLatencyMs ??
    steps.reduce(
      (sum, step) =>
        sum + (typeof step.latencyMs === "number" ? step.latencyMs : 0),
      0,
    );
  const totalLabel = formatLatency(computedTotalMs);
  const specialistLabel = specialist
    ? specialist.charAt(0).toUpperCase() + specialist.slice(1)
    : null;

  const summaryParts = [
    `Completed ${steps.length} step${steps.length === 1 ? "" : "s"}`,
    specialistLabel,
    model,
    totalLabel,
  ].filter(Boolean);

  const isOpen = isStreaming;

  return (
    <details
      className={`tr ${className || ""}`}
      open={isOpen}
      style={{
        border: "1px solid var(--chat-line)",
        borderRadius: "10px",
        background: "var(--chat-pan)",
      }}
    >
      <summary
        style={{
          padding: "8px 12px",
          cursor: "pointer",
          listStyle: "none",
          display: "flex",
          gap: "8px",
          alignItems: "center",
        }}
      >
        <span
          style={{
            transition: ".2s",
            transform: isOpen ? "rotate(90deg)" : "rotate(0)",
          }}
        >
          ›
        </span>
        <span
          style={{
            fontFamily: "ui-monospace, Menlo, monospace",
            fontSize: "10.5px",
            fontWeight: 600,
            letterSpacing: "0.06em",
            textTransform: "uppercase",
            color: "var(--chat-mut)",
          }}
        >
          {isStreaming
            ? `Working on your request${totalLabel ? ` (${totalLabel})` : ""}`
            : summaryParts.join(" · ")}
        </span>
      </summary>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "62px 1fr auto",
          gap: "8px",
          padding: "6px 12px",
          borderTop: "1px solid var(--chat-line)",
          fontSize: "12.5px",
        }}
      >
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "62px 1fr auto",
            gap: "8px",
            padding: "6px 12px",
            borderTop: "1px solid var(--chat-line)",
            fontSize: "12.5px",
          }}
        >
          {steps.map((step) => (
            <div key={step.stepId} style={{ display: "contents" }}>
              <b
                style={{
                  font: "600 10.5px ui-monospace, Menlo, monospace",
                  letterSpacing: "0.06em",
                }}
              >
                {step.phase?.toUpperCase() || "STEP"}
              </b>
              <span style={{ color: "var(--chat-fg)" }}>{step.title}</span>
              {formatLatency(step.latencyMs) ? (
                <span
                  style={{
                    color: "var(--chat-mut)",
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {formatLatency(step.latencyMs)}
                </span>
              ) : (
                <span style={{ color: "var(--chat-mut)" }}>
                  {step.status === "running" ? "live" : ""}
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
    </details>
  );
}
