import { Loader2, Send } from "lucide-react";
import { SUGGESTED_QUESTIONS } from "./recruiter-model";
import type { RecruiterWorkspace } from "./use-recruiter-workspace";
export default function ChatPanel({
  messages,
  messagesEndRef,
  askQuestion,
  input,
  setInput,
  isLoading,
}: RecruiterWorkspace) {
  return (
    <>
      {" "}
      <section className="flex min-h-[500px] flex-col rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md lg:col-span-8">
        <div className="flex-1 space-y-4 overflow-y-auto pb-4">
          {messages.map((msg, idx) => (
            <div
              key={idx}
              className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
            >
              <div className="max-w-[82%] space-y-1">
                <div
                  className={`rounded-2xl border px-4 py-2.5 text-sm ${
                    msg.role === "user"
                      ? "rounded-tr-sm border-cd-btn-bg bg-cd-btn-bg text-cd-btn-ink"
                      : "rounded-tl-sm border-cd-line bg-cd-bg/80 text-cd-text"
                  }`}
                >
                  <p className="whitespace-pre-wrap">{msg.content}</p>
                </div>
                <div
                  className={`flex items-center gap-1.5 font-mono text-3xs text-cd-muted ${
                    msg.role === "user" ? "justify-end" : "justify-start"
                  }`}
                >
                  <span>{msg.role === "user" ? "You" : "Recruiter AI"}</span>
                  {msg.sources?.length ? (
                    <span>· sources: {msg.sources.join(", ")}</span>
                  ) : null}
                </div>
              </div>
            </div>
          ))}
          <div ref={messagesEndRef} />
        </div>

        {messages.length === 1 ? (
          <div className="mb-3 flex flex-wrap gap-1.5 border-t border-cd-line pt-3">
            {SUGGESTED_QUESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => void askQuestion(q)}
                className="rounded-full border border-cd-line bg-cd-bg px-3 py-1 font-mono text-3xs text-cd-text uppercase transition-colors hover:border-cd-text"
              >
                {q}
              </button>
            ))}
          </div>
        ) : null}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void askQuestion(input);
          }}
          className="flex gap-2 border-t border-cd-line pt-3"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about Divyesh's skills, projects, or experience…"
            disabled={isLoading}
            className="min-w-0 flex-1 rounded-xl border border-cd-line bg-cd-bg px-3.5 py-2.5 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <button
            type="submit"
            disabled={!input.trim() || isLoading}
            className="inline-flex items-center gap-1.5 rounded-xl bg-cd-btn-bg px-4 py-2.5 text-xs font-semibold text-cd-btn-ink hover:bg-cd-btn-bg-hover disabled:opacity-50"
          >
            {isLoading ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="size-3.5" aria-hidden="true" />
            )}
            <span>Ask</span>
          </button>
        </form>
      </section>
    </>
  );
}
