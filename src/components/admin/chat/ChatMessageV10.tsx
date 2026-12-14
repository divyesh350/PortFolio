"use client";

import { ExecutionTraceV10 } from "./ExecutionTraceV10";
import {
  sanitizeActionChips,
  type ActionChip,
} from "@/server/jarvis/formatters/outbound-formatter";
import type { ChatMessageRecord } from "@/server/jarvis/chat-service";
import type { PlacesSearchPayload } from "@/server/jarvis/places/places-service";

interface ChatMessageV10Props {
  message: ChatMessageRecord;
  isUser: boolean;
  diagnostic?: {
    code: string;
    title: string;
    explanation: string;
    remediationAction?: {
      label: string;
      type: "open_external" | "navigate" | "retry";
      url?: string;
      route?: string;
      retryPrompt?: string;
    };
  };
  telemetry?: {
    latencyMs?: number;
    provider?: string;
    model?: string;
    toolNames?: string[];
  };
  onQuickChip?: (chip: ActionChip) => void;
  onRetry?: (prompt: string) => void;
}

function QuickChip({
  chip,
  onClick,
  loading,
  settled,
  statusLabel,
  error,
}: {
  chip: ActionChip;
  onClick: () => void;
  loading?: boolean;
  settled?: ActionChip;
  statusLabel?: string;
  error?: string;
}) {
  if (chip.kind === "gmail_open_draft") return null;

  if (settled || statusLabel) {
    return (
      <span
        style={{
          font: "10.5px ui-monospace, Menlo, monospace",
          color: "var(--chat-mut)",
          display: "flex",
          alignItems: "center",
          gap: "6px",
        }}
      >
        <span
          style={{
            width: "7px",
            height: "7px",
            borderRadius: "50%",
            background: "var(--chat-fg)",
            animation: "pl 1s infinite",
          }}
        />
        {statusLabel || settled?.label || "Done"}
      </span>
    );
  }

  if (error) {
    return (
      <span
        style={{
          font: "10.5px ui-monospace, Menlo, monospace",
          color: "var(--chat-fg)",
          display: "flex",
          alignItems: "center",
          gap: "6px",
        }}
      >
        <span style={{ color: "var(--chat-fg)" }}>✕</span>
        {error}
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={loading}
      style={{
        border: "1px solid var(--chat-line)",
        borderRadius: "99px",
        padding: "4px 10px",
        font: "10.5px ui-monospace, Menlo, monospace",
        textTransform: "uppercase",
        letterSpacing: "0.05em",
        color: "var(--chat-mut)",
        background: "transparent",
        cursor: loading ? "not-allowed" : "pointer",
        opacity: loading ? 0.5 : 1,
      }}
    >
      {loading ? "..." : chip.label}
    </button>
  );
}

export function ChatMessageV10({
  message,
  isUser,
  diagnostic,
  telemetry,
  onQuickChip,
  onRetry,
}: ChatMessageV10Props) {
  const executionTrace = message.metadata?.executionTrace;
  const chips = sanitizeActionChips(message.metadata?.actionChips);
  const question = message.metadata?.question;
  const places = message.metadata?.places as PlacesSearchPayload | undefined;

  if (isUser) {
    return (
      <div
        className="u"
        style={{
          alignSelf: "flex-end",
          background: "var(--chat-sub)",
          borderRadius: "14px",
          padding: "8px 14px",
          maxWidth: "80%",
        }}
      >
        {message.content}
      </div>
    );
  }

  return (
    <article
      className="a"
      style={{ display: "flex", flexDirection: "column", gap: "10px" }}
    >
      {/* Execution Trace */}
      {executionTrace?.steps && executionTrace.steps.length > 0 ? (
        <ExecutionTraceV10
          steps={executionTrace.steps}
          isStreaming={false}
          totalLatencyMs={executionTrace.totalLatencyMs ?? telemetry?.latencyMs}
          specialist={executionTrace.specialist}
          model={executionTrace.model ?? telemetry?.model}
        />
      ) : null}

      {/* Diagnostic Error */}
      {diagnostic ? (
        <div
          style={{
            border: "1px solid var(--chat-line)",
            borderRadius: "10px",
            background: "var(--chat-pan)",
            padding: "8px 12px",
          }}
        >
          <details
            className="tr"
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
              <span style={{ transition: ".2s" }}>›</span>
              <span
                style={{
                  font: "10.5px ui-monospace, Menlo, monospace",
                  letterSpacing: "0.06em",
                  fontWeight: 600,
                  color: "var(--chat-fg)",
                }}
              >
                <svg
                  className="size-3.5"
                  style={{ color: "var(--chat-fg)" }}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                  <line x1="12" y1="9" x2="12" y2="13" />
                  <line x1="12" y1="17" x2="12.01" y2="17" />
                </svg>
                {diagnostic.title}
              </span>
            </summary>
            <p
              style={{
                padding: "0 12px 8px",
                fontSize: "12.5px",
                color: "var(--chat-fg)",
              }}
            >
              {diagnostic.explanation}
            </p>
            {diagnostic.remediationAction && (
              <div
                style={{ padding: "0 12px 8px", display: "flex", gap: "8px" }}
              >
                <button
                  type="button"
                  onClick={() => {
                    const act = diagnostic.remediationAction!;
                    if (
                      act.type === "open_external" &&
                      act.url &&
                      /^https?:\/\//i.test(act.url)
                    ) {
                      window.open(act.url, "_blank", "noopener,noreferrer");
                    } else if (
                      act.type === "navigate" &&
                      act.route?.startsWith("/admin")
                    ) {
                      window.location.href = act.route;
                    } else if (act.type === "retry" && act.retryPrompt) {
                      onRetry?.(act.retryPrompt);
                    }
                  }}
                  style={{
                    border: "1px solid var(--chat-line)",
                    borderRadius: "8px",
                    padding: "6px 11px",
                    font: "inherit",
                    cursor: "pointer",
                    background: "var(--chat-fg)",
                    color: "var(--chat-bg)",
                  }}
                >
                  {diagnostic.remediationAction.type === "open_external" ? (
                    <>
                      <svg
                        className="inline size-3.5"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                        <polyline points="15 3 21 3 21 9" />
                        <line x1="10" y1="14" x2="21" y2="3" />
                      </svg>
                      {diagnostic.remediationAction.label}
                    </>
                  ) : (
                    diagnostic.remediationAction.label
                  )}
                </button>
              </div>
            )}
          </details>
        </div>
      ) : null}

      {/* Assistant Message Content */}
      <div
        style={{
          color: "var(--chat-fg)",
          lineHeight: 1.6,
          whiteSpace: "pre-wrap",
        }}
      >
        {message.content}
      </div>

      {/* Places Results */}
      {places && places.status === "ok" && places.results.length > 0 ? (
        <div style={{ marginTop: "8px" }}>
          <p
            style={{
              font: "10.5px ui-monospace, Menlo, monospace",
              color: "var(--chat-mut)",
              marginBottom: "8px",
              textTransform: "uppercase",
              letterSpacing: "0.08em",
            }}
          >
            Results · {places.results.length} found
          </p>
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {places.results.slice(0, 5).map((result, idx) => (
              <div
                key={idx}
                style={{
                  border: "1px solid var(--chat-line)",
                  borderRadius: "8px",
                  padding: "8px 12px",
                  background: "var(--chat-pan)",
                  fontSize: "11px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    marginBottom: "4px",
                  }}
                >
                  <b style={{ color: "var(--chat-fg)" }}>{result.name}</b>
                  {result.rating ? (
                    <span style={{ color: "var(--chat-mut)" }}>
                      {result.rating}★ ({result.ratingCount})
                    </span>
                  ) : null}
                </div>
                <div style={{ color: "var(--chat-mut)", fontSize: "10px" }}>
                  {result.area}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Ask User Question */}
      {question &&
      question.text &&
      question.options &&
      question.options.length > 0 ? (
        <div
          style={{
            border: "1px solid var(--chat-line)",
            borderRadius: "12px",
            padding: "12px 14px",
            background: "var(--chat-pan)",
            marginTop: "10px",
          }}
        >
          <div
            style={{
              font: "10.5px ui-monospace, Menlo, monospace",
              color: "var(--chat-mut)",
              marginBottom: "8px",
              textTransform: "uppercase",
              letterSpacing: "0.08em",
            }}
          >
            Decision needed
          </div>
          <p style={{ marginBottom: "10px", color: "var(--chat-fg)" }}>
            {question.text}
          </p>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            {question.options.map((opt, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() =>
                  onQuickChip?.({
                    id: `answer_${Date.now()}_${idx}`,
                    kind: "retry_turn",
                    label: opt,
                    retryPrompt: opt,
                    questionTopic: question.topic,
                  } as ActionChip)
                }
                style={{
                  border: "1px solid var(--chat-line)",
                  borderRadius: "8px",
                  padding: "6px 11px",
                  font: "inherit",
                  cursor: "pointer",
                  background: "transparent",
                  color: "inherit",
                }}
              >
                {opt}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {/* Action Chips */}
      {chips.length > 0 ? (
        <div
          className="opts"
          style={{
            display: "flex",
            gap: "8px",
            flexWrap: "wrap",
            marginTop: "10px",
          }}
        >
          {chips.map((chip, idx) => (
            <QuickChip
              key={`${message.id}-${idx}`}
              chip={chip}
              onClick={() => onQuickChip?.(chip)}
            />
          ))}
        </div>
      ) : null}

      {/* Feedback */}
      <div
        className="fb"
        style={{
          display: "flex",
          gap: "12px",
          color: "var(--chat-mut)",
          fontSize: "12px",
          marginTop: "10px",
        }}
      >
        <span>👍</span>
        <span>Correct JARVIS</span>
      </div>
    </article>
  );
}
