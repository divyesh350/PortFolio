import { Badge } from "@/components/ui/badge";
import LocalModelStatusPanel from "./local-model-status-panel";
import type { SettingsWorkspace } from "./use-settings-workspace";
export default function ModelsPanel({
  formData,
  setFormData,
  agents,
  configuredProviders,
  llmHealth,
  llmHealthStatus,
}: SettingsWorkspace) {
  return (
    <>
      <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md">
        <h2 className="mb-4 font-mono text-3xs tracking-label text-cd-muted uppercase">
          Multi-Agent Orchestrator &amp; Model Rotation
        </h2>
        <div className="mb-5 space-y-2 text-xs text-cd-muted">
          <h3 className="text-cd-text">Provider health</h3>
          {llmHealthStatus === "loading" ? (
            <p>Loading provider health…</p>
          ) : llmHealthStatus === "error" ? (
            <p>Provider health unavailable. Retry after the API recovers.</p>
          ) : llmHealth.length === 0 ? (
            <p>No LLM usage recorded yet. Health appears after live calls.</p>
          ) : (
            llmHealth.map((row) => (
              <div
                key={row.provider}
                className="flex flex-wrap justify-between gap-2"
              >
                <span>{row.provider}</span>
                <span>
                  {row.healthy ? "Healthy" : "Degraded"} · {row.ok} ok /{" "}
                  {row.err} err · {row.latencyMs} ms
                </span>
              </div>
            ))
          )}
          <h3 className="text-cd-text">Private model access</h3>
          {configuredProviders.map((provider) => (
            <div
              key={provider.id}
              className="flex flex-wrap justify-between gap-2"
            >
              <span>{provider.label}</span>
              <span>
                {provider.privateAllowed ? "Allowed" : "Blocked"}
                {provider.billingConfirmed === false &&
                  " · Gemini billing unconfirmed"}
              </span>
            </div>
          ))}
          {!configuredProviders.some((provider) => provider.privateAllowed) && (
            <p>
              No approved model is available for private requests. Check API
              keys and the server allowlist.
            </p>
          )}
          <p>
            Changing model rotation cannot override the server allowlist. Gemini
            also requires billing confirmation by the operator.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
              Auto Model Rotation Policy
            </label>
            <select
              value={formData.llmRotationPolicy}
              onChange={(e) =>
                setFormData({
                  ...formData,
                  llmRotationPolicy: e.target.value,
                })
              }
              className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
            >
              <option value="free_first_best">
                Strict Free — no paid LLM fallback
              </option>
              <option value="performance">Fast Free — speed priority</option>
              <option value="hybrid">Free First, Paid Fallback (Opt-in)</option>
              <option value="best_quality">
                Highest Quality First (Includes Paid)
              </option>
            </select>
          </div>

          <div>
            <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
              Default Browser Runtime
            </label>
            <select
              value={formData.defaultBrowserProvider}
              onChange={(e) =>
                setFormData({
                  ...formData,
                  defaultBrowserProvider: e.target.value,
                })
              }
              className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
            >
              <option value="ask">Ask Each Time (AI Recommends)</option>
              <option value="docker_chromium">Docker Chromium (Local)</option>
              <option value="browserless">Browserless Cloud</option>
              <option value="anchor">Anchor Browser</option>
              <option value="kernel">Kernel Cloud Browser</option>
            </select>
          </div>

          <div className="flex items-center justify-between rounded-lg border border-cd-line bg-cd-bg/60 px-3 py-2">
            <div>
              <div className="font-mono text-3xs text-cd-text uppercase">
                CRUD UI Approval Gate
              </div>
              <div className="text-2xs text-cd-muted">
                All AI writes require UI approval (locked ON)
              </div>
            </div>
            <Badge tone="ok">Always On</Badge>
          </div>
        </div>

        {agents.length > 0 ? (
          <div className="mt-4 border-t border-cd-line pt-4">
            <div className="mb-2 font-mono text-3xs text-cd-muted uppercase">
              Per-Agent Model Overrides
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {agents.map((ag) => {
                const currentOv = formData.agentModelOverrides[ag.id];
                const val =
                  currentOv?.provider && currentOv?.model
                    ? `${currentOv.provider}::${currentOv.model}`
                    : "";
                return (
                  <div
                    key={ag.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-cd-line bg-cd-bg/60 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-cd-text">
                        {ag.name}
                      </div>
                      <div className="truncate font-mono text-3xs text-cd-muted">
                        {ag.role}
                      </div>
                    </div>
                    <select
                      value={val}
                      onChange={(e) => {
                        const raw = e.target.value;
                        const next = { ...formData.agentModelOverrides };
                        if (!raw) {
                          delete next[ag.id];
                        } else {
                          const [prov, ...rest] = raw.split("::");
                          next[ag.id] = {
                            provider: prov,
                            model: rest.join("::"),
                          };
                        }
                        setFormData({
                          ...formData,
                          agentModelOverrides: next,
                        });
                      }}
                      className="max-w-47.5 rounded-md border border-cd-line bg-cd-surface px-2 py-1 font-mono text-3xs text-cd-text outline-none"
                    >
                      <option value="">Auto (Rotate Free Best)</option>
                      {configuredProviders.map((prov) => (
                        <optgroup
                          key={prov.id}
                          label={
                            prov.privateAllowed
                              ? prov.label
                              : prov.label + " (blocked)"
                          }
                          disabled={!prov.privateAllowed}
                        >
                          {prov.models.map((m) => (
                            <option
                              key={`${m.provider}::${m.modelId}`}
                              value={`${m.provider}::${m.modelId}`}
                            >
                              {m.label}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </section>
      <LocalModelStatusPanel />
    </>
  );
}
