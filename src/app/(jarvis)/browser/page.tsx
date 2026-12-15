/**
 * @file page.tsx
 * @description JARVIS Browser Automation Control — monochrome Command Deck
 *              workspace for sessions, site configs, providers, and site connections.
 */

"use client";

import { useState, useEffect, useCallback } from "react";
import { Globe, ShieldCheck } from "lucide-react";
import {
  JarvisPageShell,
  JarvisStatusBanner,
  type JarvisBannerNotice,
} from "@/components/jarvis/jarvis-hud-nav";
import { PageHeader } from "@/components/admin/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { StatStrip, type StatStripItem } from "@/components/ui/stat-strip";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { formatIstDateTime } from "@/lib/ist-format";

interface Session {
  id: string;
  provider: string;
  site: string;
  status: string;
  startedAt: string;
  endedAt: string | null;
}

interface SiteConfig {
  site: string;
  mode: string;
  dailyCap: number;
  provider: string;
}

interface ProviderConfig {
  id: string;
  provider: string;
  enabled: boolean;
  priority: number;
  monthlyBudgetMicros: number;
  spentMicros: number;
}

interface SiteConnection {
  id: string;
  site: string;
  loginState: string;
  authMode: string;
  accountLabel: string | null;
}

export default function BrowserPage() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [siteConfigs, setSiteConfigs] = useState<SiteConfig[]>([]);
  const [providerConfigs, setProviderConfigs] = useState<ProviderConfig[]>([]);
  const [connections, setConnections] = useState<SiteConnection[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [notice, setNotice] = useState<JarvisBannerNotice | null>(null);
  const [activeTab, setActiveTab] = useState<
    "sessions" | "sites" | "providers" | "connections"
  >("sessions");

  const fetchData = useCallback(async () => {
    try {
      const [sRes, scRes, pRes, cRes] = await Promise.all([
        fetch("/api/browser/sessions", { cache: "no-store" }),
        fetch("/api/browser/sites", { cache: "no-store" }),
        fetch("/api/browser/providers", { cache: "no-store" }),
        fetch("/api/browser/connections", { cache: "no-store" }),
      ]);
      if (sRes.ok) setSessions((await sRes.json()) as Session[]);
      if (scRes.ok) setSiteConfigs((await scRes.json()) as SiteConfig[]);
      if (pRes.ok) setProviderConfigs((await pRes.json()) as ProviderConfig[]);
      if (cRes.ok) setConnections((await cRes.json()) as SiteConnection[]);
    } catch {
      setNotice({
        tone: "bad",
        text: "Failed to load browser automation data.",
      });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/api/browser/sessions", { cache: "no-store" }),
      fetch("/api/browser/sites", { cache: "no-store" }),
      fetch("/api/browser/providers", { cache: "no-store" }),
      fetch("/api/browser/connections", { cache: "no-store" }),
    ])
      .then(async ([sRes, scRes, pRes, cRes]) => {
        if (!active) return;
        if (sRes.ok) setSessions((await sRes.json()) as Session[]);
        if (scRes.ok) setSiteConfigs((await scRes.json()) as SiteConfig[]);
        if (pRes.ok)
          setProviderConfigs((await pRes.json()) as ProviderConfig[]);
        if (cRes.ok) setConnections((await cRes.json()) as SiteConnection[]);
      })
      .catch(() => {
        if (active) {
          setNotice({
            tone: "bad",
            text: "Failed to load browser automation data.",
          });
        }
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const toggleProvider = async (provider: ProviderConfig) => {
    const res = await fetch(`/api/browser/providers/${provider.provider}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !provider.enabled }),
    });
    if (res.ok) {
      setNotice({
        tone: "ok",
        text: `Provider '${provider.provider}' ${!provider.enabled ? "enabled" : "disabled"}.`,
      });
      await fetchData();
    }
  };

  const toggleSiteMode = async (cfg: SiteConfig) => {
    const nextMode = cfg.mode === "off" ? "assist" : "off";
    const res = await fetch(
      `/api/browser/sites/${encodeURIComponent(cfg.site)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: nextMode }),
      },
    );
    if (res.ok) {
      setNotice({
        tone: "ok",
        text: `Site '${cfg.site}' set to ${nextMode}.`,
      });
      await fetchData();
    }
  };

  const runningCount = sessions.filter((s) => s.status === "running").length;
  const enabledProviders = providerConfigs.filter((p) => p.enabled).length;

  const stats: StatStripItem[] = [
    {
      id: "sessions",
      label: "Sessions",
      value: sessions.length,
      sublabel: `${runningCount} running now`,
      tone: runningCount > 0 ? "ok" : "default",
    },
    {
      id: "sites",
      label: "Site Rules",
      value: siteConfigs.length,
      sublabel: `${siteConfigs.filter((s) => s.mode !== "off").length} active`,
    },
    {
      id: "providers",
      label: "Providers",
      value: `${enabledProviders}/${providerConfigs.length}`,
      sublabel: "Cloud & local CDP",
    },
    {
      id: "connections",
      label: "Site Auth",
      value: connections.length,
      sublabel: "Tracked logins",
    },
  ];

  const statusTone = (status: string) => {
    if (status === "completed" || status === "running") return "ok";
    if (status === "failed") return "bad";
    if (status === "pending") return "signal";
    return "default";
  };

  return (
    <JarvisPageShell>
      <PageHeader
        eyebrow="JARVIS · Execution"
        title="Browser Automation"
        description="Inspect CDP / cloud browser sessions, site guardrails, provider budgets, and session vault connections."
      />

      <JarvisStatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      <StatStrip items={stats} className="mb-6" />

      <Tabs
        value={activeTab}
        onValueChange={(v) =>
          setActiveTab(v as "sessions" | "sites" | "providers" | "connections")
        }
      >
        <TabsList className="mb-6">
          <TabsTrigger value="sessions">
            Sessions ({sessions.length})
          </TabsTrigger>
          <TabsTrigger value="sites">
            Site Configs ({siteConfigs.length})
          </TabsTrigger>
          <TabsTrigger value="providers">
            Providers ({providerConfigs.length})
          </TabsTrigger>
          <TabsTrigger value="connections">
            Connections ({connections.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="sessions">
          <div className="overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
            {isLoading ? (
              <div className="p-8 text-center font-mono text-xs text-cd-muted">
                Loading sessions…
              </div>
            ) : sessions.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<Globe className="size-4" aria-hidden="true" />}
                  title="No browser sessions recorded"
                  description="Sessions initiated by JARVIS browser tools will stream and appear here."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead className="border-b border-cd-line bg-cd-bg/60 font-mono text-3xs tracking-label text-cd-muted uppercase">
                    <tr>
                      <th className="px-5 py-3">Site</th>
                      <th className="px-5 py-3">Provider</th>
                      <th className="px-5 py-3">Status</th>
                      <th className="px-5 py-3">Started</th>
                      <th className="px-5 py-3">Ended</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-cd-line text-sm">
                    {sessions.map((s) => (
                      <tr key={s.id} className="hover:bg-cd-surface-2/60">
                        <td className="px-5 py-3.5 font-medium text-cd-text">
                          {s.site}
                        </td>
                        <td className="px-5 py-3.5 font-mono text-xs text-cd-muted">
                          {s.provider}
                        </td>
                        <td className="px-5 py-3.5">
                          <Badge dot tone={statusTone(s.status)}>
                            {s.status}
                          </Badge>
                        </td>
                        <td className="px-5 py-3.5 font-mono text-xs text-cd-muted">
                          {formatIstDateTime(s.startedAt) ?? s.startedAt}
                        </td>
                        <td className="px-5 py-3.5 font-mono text-xs text-cd-muted">
                          {s.endedAt
                            ? (formatIstDateTime(s.endedAt) ?? s.endedAt)
                            : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </TabsContent>

        <TabsContent value="sites">
          <div className="overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
            {siteConfigs.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<ShieldCheck className="size-4" aria-hidden="true" />}
                  title="No site policies configured"
                  description="Site allowlist modes and daily caps protect automated runs."
                />
              </div>
            ) : (
              <div className="divide-y divide-cd-line">
                {siteConfigs.map((cfg) => (
                  <div
                    key={cfg.site}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
                  >
                    <div>
                      <div className="text-sm font-medium text-cd-text">
                        {cfg.site}
                      </div>
                      <div className="font-mono text-3xs text-cd-muted">
                        Provider: {cfg.provider} · Daily cap: {cfg.dailyCap}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge dot tone={cfg.mode !== "off" ? "ok" : "default"}>
                        {cfg.mode}
                      </Badge>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void toggleSiteMode(cfg)}
                      >
                        {cfg.mode === "off" ? "Enable assist" : "Turn off"}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </TabsContent>

        <TabsContent value="providers">
          <div className="overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
            {providerConfigs.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  title="No providers configured"
                  description="Configure Browserless, Kernel, Anchor, or Playwright providers."
                />
              </div>
            ) : (
              <div className="divide-y divide-cd-line">
                {providerConfigs.map((p) => (
                  <div
                    key={p.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
                  >
                    <div>
                      <div className="text-sm font-medium text-cd-text">
                        {p.provider}
                      </div>
                      <div className="font-mono text-3xs text-cd-muted">
                        Priority {p.priority} · Spent $
                        {(p.spentMicros / 1_000_000).toFixed(2)} / $
                        {(p.monthlyBudgetMicros / 1_000_000).toFixed(2)}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <Badge dot tone={p.enabled ? "ok" : "default"}>
                        {p.enabled ? "Enabled" : "Disabled"}
                      </Badge>
                      <Switch
                        checked={p.enabled}
                        onCheckedChange={() => void toggleProvider(p)}
                        aria-label={`Toggle ${p.provider}`}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </TabsContent>

        <TabsContent value="connections">
          <div className="overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
            {connections.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  title="No site connections saved"
                  description="Authenticated site login states appear here once verified."
                />
              </div>
            ) : (
              <div className="divide-y divide-cd-line">
                {connections.map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center justify-between gap-3 px-5 py-3.5"
                  >
                    <div>
                      <div className="text-sm font-medium text-cd-text">
                        {c.site}
                      </div>
                      <div className="font-mono text-3xs text-cd-muted">
                        {c.authMode}
                        {c.accountLabel ? ` · ${c.accountLabel}` : ""}
                      </div>
                    </div>
                    <Badge
                      dot
                      tone={c.loginState === "verified" ? "ok" : "default"}
                    >
                      {c.loginState}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </div>
        </TabsContent>
      </Tabs>
    </JarvisPageShell>
  );
}
