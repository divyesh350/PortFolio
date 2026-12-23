import PairChrome from "./pair-chrome";
import { RequestActions } from "@/components/jarvis/request-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Bot, Loader2, Send, Square } from "lucide-react";
import type { BrowserWorkspace } from "./use-browser-workspace";
export default function CopilotPanel({
  activeSessionId,
  copilotMessages,
  copilotBusy,
  handleCopilotSend,
  setActiveTab,
  copilotEndRef,
  copilotInput,
  setCopilotInput,
  handleCopilotStop,
}: BrowserWorkspace) {
  return (
    <>
      <div className="order-first flex h-[clamp(20rem,calc(100dvh-27rem),30rem)] min-w-0 flex-col rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md lg:order-0 lg:col-span-5 lg:h-[clamp(24rem,calc(100dvh-25rem),35rem)]">
        <div className="mb-3 flex items-center justify-between gap-2 border-b border-cd-line pb-2.5">
          <div className="flex items-center gap-2">
            <Bot className="size-4 text-cd-text" aria-hidden="true" />
            <div>
              <div className="font-mono text-3xs tracking-label text-cd-text uppercase">
                Browser Copilot
              </div>
              <div className="text-2xs text-cd-muted">Commands and updates</div>
            </div>
          </div>
          {activeSessionId ? (
            <Badge dot tone="ok">
              Linked
            </Badge>
          ) : (
            <Badge>Ready</Badge>
          )}
        </div>

        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-1">
          {copilotMessages.map((m) => (
            <div
              key={m.id}
              className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
            >
              <div
                className={`max-w-[94%] rounded-xl border px-3 py-2 text-sm/relaxed wrap-anywhere ${
                  m.role === "user"
                    ? "border-cd-btn-bg bg-cd-btn-bg text-cd-btn-ink"
                    : m.needsInput
                      ? "border-cd-warn/50 bg-cd-bg/85 text-cd-text"
                      : "border-cd-line bg-cd-bg/75 text-cd-text"
                }`}
              >
                {m.needsInput ? (
                  <div className="text-cd-warn mb-1 font-mono text-3xs tracking-label uppercase">
                    Input Needed
                    {m.missingFields?.length
                      ? ` · ${m.missingFields.join(", ")}`
                      : ""}
                  </div>
                ) : m.actionExecuted ? (
                  <div className="mb-1 font-mono text-3xs tracking-label text-cd-ok uppercase">
                    Executed · {m.actionExecuted}
                  </div>
                ) : null}
                <p className="wrap-break-word whitespace-pre-wrap">
                  {m.content}
                </p>
                {m.role === "assistant" && (
                  <RequestActions
                    text={m.content}
                    busy={copilotBusy}
                    latest={m === copilotMessages.at(-1)}
                    send={(prompt) => void handleCopilotSend(prompt)}
                    openProfile={() => setActiveTab("profile")}
                  />
                )}
                {m.browserOptions && m.browserOptions.length > 0 ? (
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {m.browserOptions.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={copilotBusy || !opt.configured}
                        onClick={() =>
                          void handleCopilotSend(opt.name, {
                            provider: opt.id,
                            pendingUrl: m.pendingUrl,
                            pendingInstruction: m.pendingInstruction,
                          })
                        }
                        title={
                          opt.configured
                            ? opt.cost || opt.name
                            : `Missing ${opt.missingKey || "API key"}`
                        }
                        className="rounded-lg border border-cd-line bg-cd-surface px-2.5 py-1 font-mono text-3xs text-cd-text uppercase transition-colors hover:border-cd-text disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        {opt.kind === "local" ? "Local Docker" : "Cloud"} ·{" "}
                        {opt.name}
                        {!opt.configured ? " (add key)" : ""}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          ))}
          {copilotBusy ? (
            <div className="flex items-center gap-2 font-mono text-3xs text-cd-muted">
              <Loader2 className="size-3 animate-spin" />
              <span>Executing in browser…</span>
            </div>
          ) : null}
          {!activeSessionId &&
            copilotMessages.length === 1 &&
            copilotMessages[0]?.id === "welcome" && (
              <div className="flex flex-wrap gap-2 pt-1">
                <PairChrome />
                {["Open Naukri on my Mac", "Personal Chrome status"].map(
                  (cmd) => (
                    <button
                      type="button"
                      key={cmd}
                      className="min-h-10 rounded-full border border-cd-line-strong px-3 py-2 text-left text-xs text-cd-text hover:bg-cd-surface-2"
                      onClick={() => setCopilotInput(cmd)}
                    >
                      {cmd}
                    </button>
                  ),
                )}
              </div>
            )}
          <div ref={copilotEndRef} />
        </div>

        {activeSessionId ? (
          <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-cd-line pt-2.5">
            {(["Take Over", "Resume", "Stop Session"] as const).map((q) => (
              <button
                key={q}
                type="button"
                disabled={copilotBusy}
                onClick={() => void handleCopilotSend(q)}
                className="rounded-full border border-cd-line bg-cd-bg/70 px-2.5 py-1 font-mono text-3xs text-cd-text uppercase transition-colors hover:border-cd-text disabled:opacity-50"
              >
                {q}
              </button>
            ))}
          </div>
        ) : null}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleCopilotSend();
          }}
          className="mt-2.5 flex gap-2 [&_button]:min-h-11"
        >
          <input
            type="text"
            value={copilotInput}
            onChange={(e) => setCopilotInput(e.target.value)}
            aria-label="Browser command"
            placeholder="Enter a command…"
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-base text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text sm:text-sm"
          />
          {copilotBusy ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCopilotStop}
            >
              <Square className="size-3 fill-current" aria-hidden="true" />
              <span>Stop</span>
            </Button>
          ) : (
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={!copilotInput.trim()}
            >
              <Send className="size-3.5" aria-hidden="true" />
              <span>Run</span>
            </Button>
          )}
        </form>
      </div>
    </>
  );
}
