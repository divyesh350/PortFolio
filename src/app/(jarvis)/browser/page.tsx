/**
 * @file page.tsx
 * @description JARVIS Browser Automation Control.
 */

"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";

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

export default function BrowserPage() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [siteConfigs, setSiteConfigs] = useState<SiteConfig[]>([]);
  const [providerConfigs, setProviderConfigs] = useState<ProviderConfig[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<
    "sessions" | "sites" | "providers"
  >("sessions");

  const fetchData = useCallback(async () => {
    try {
      const [sessionsRes, sitesRes, providersRes] = await Promise.all([
        fetch("/api/browser/sessions"),
        fetch("/api/browser/sites"),
        fetch("/api/browser/providers"),
      ]);
      if (sessionsRes.ok) setSessions(await sessionsRes.json());
      if (sitesRes.ok) setSiteConfigs(await sitesRes.json());
      if (providersRes.ok) setProviderConfigs(await providersRes.json());
    } catch (error) {
      console.error("Failed to fetch browser data:", error);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await fetchData();
    })();
  }, [fetchData]);

  const getStatusColor = (status: string) => {
    switch (status) {
      case "completed":
        return "bg-green-900/30 text-green-400";
      case "running":
        return "bg-blue-900/30 text-blue-400";
      case "pending":
        return "bg-yellow-900/30 text-yellow-400";
      case "failed":
        return "bg-red-900/30 text-red-400";
      default:
        return "bg-gray-700 text-gray-400";
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-gray-950 text-gray-100">
      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-gray-800 bg-gray-900/80 backdrop-blur-sm">
        <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-16 items-center justify-between">
            <div className="flex items-center gap-4">
              <Link href="/chat" className="text-xl font-bold text-white">
                JARVIS
              </Link>
              <nav className="hidden items-center gap-6 text-sm md:flex">
                <Link href="/chat" className="text-gray-400 hover:text-white">
                  Chat
                </Link>
                <Link href="/skills" className="text-gray-400 hover:text-white">
                  Skills
                </Link>
                <Link
                  href="/artifacts"
                  className="text-gray-400 hover:text-white"
                >
                  Artifacts
                </Link>
                <Link
                  href="/life-os"
                  className="text-gray-400 hover:text-white"
                >
                  Life OS
                </Link>
                <Link
                  href="/obsidian"
                  className="text-gray-400 hover:text-white"
                >
                  Obsidian
                </Link>
                <Link href="/browser" className="font-medium text-cyan-400">
                  Browser
                </Link>
                <Link
                  href="/recruiter"
                  className="text-gray-400 hover:text-white"
                >
                  Recruiter
                </Link>
                <Link
                  href="/settings"
                  className="text-gray-400 hover:text-white"
                >
                  Settings
                </Link>
              </nav>
            </div>
            <form action="/api/auth/logout" method="POST">
              <button
                type="submit"
                className="text-sm text-gray-400 hover:text-white"
              >
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8">
        <div className="mb-8">
          <h1 className="text-3xl font-bold text-white">Browser Automation</h1>
          <p className="mt-1 text-gray-400">
            Manage browser sessions, site configs, and providers
          </p>
        </div>

        <Tabs
          value={activeTab}
          onValueChange={(v) =>
            setActiveTab(v as "sessions" | "sites" | "providers")
          }
        >
          <TabsList className="mb-6 grid w-full grid-cols-3">
            <TabsTrigger value="sessions">Sessions</TabsTrigger>
            <TabsTrigger value="sites">Site Configs</TabsTrigger>
            <TabsTrigger value="providers">Providers</TabsTrigger>
          </TabsList>

          {/* Sessions */}
          <TabsContent value="sessions">
            <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900">
              {isLoading ? (
                <div className="p-8 text-center text-gray-400">Loading...</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="border-b border-gray-800 bg-gray-950">
                      <tr>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Site
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Provider
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Status
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Started
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Ended
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-800">
                      {sessions.length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="px-6 py-12 text-center text-gray-400"
                          >
                            No sessions yet.
                          </td>
                        </tr>
                      ) : (
                        sessions.map((session) => (
                          <tr key={session.id} className="hover:bg-gray-950">
                            <td className="px-6 py-4">
                              <div className="font-medium text-white">
                                {session.site}
                              </div>
                            </td>
                            <td className="px-6 py-4 text-sm text-gray-300">
                              {session.provider}
                            </td>
                            <td className="px-6 py-4">
                              <span
                                className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${getStatusColor(session.status)}`}
                              >
                                {session.status}
                              </span>
                            </td>
                            <td className="px-6 py-4 text-sm text-gray-400">
                              {new Date(session.startedAt).toLocaleString()}
                            </td>
                            <td className="px-6 py-4 text-sm text-gray-400">
                              {session.endedAt
                                ? new Date(session.endedAt).toLocaleString()
                                : "—"}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </TabsContent>

          {/* Site Configs */}
          <TabsContent value="sites">
            <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900">
              {isLoading ? (
                <div className="p-8 text-center text-gray-400">Loading...</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="border-b border-gray-800 bg-gray-950">
                      <tr>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Site
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Mode
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Daily Cap
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Provider
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-800">
                      {siteConfigs.length === 0 ? (
                        <tr>
                          <td
                            colSpan={4}
                            className="px-6 py-12 text-center text-gray-400"
                          >
                            No site configs yet.
                          </td>
                        </tr>
                      ) : (
                        siteConfigs.map((config) => (
                          <tr key={config.site} className="hover:bg-gray-950">
                            <td className="px-6 py-4 font-medium text-white">
                              {config.site}
                            </td>
                            <td className="px-6 py-4">
                              <span
                                className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${config.mode === "on" ? "bg-green-900/30 text-green-400" : "bg-gray-700 text-gray-400"}`}
                              >
                                {config.mode}
                              </span>
                            </td>
                            <td className="px-6 py-4 text-sm text-gray-300">
                              {config.dailyCap}
                            </td>
                            <td className="px-6 py-4 text-sm text-gray-300">
                              {config.provider}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </TabsContent>

          {/* Providers */}
          <TabsContent value="providers">
            <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900">
              {isLoading ? (
                <div className="p-8 text-center text-gray-400">Loading...</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="border-b border-gray-800 bg-gray-950">
                      <tr>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Provider
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Enabled
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Priority
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Budget
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Spent
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-800">
                      {providerConfigs.length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="px-6 py-12 text-center text-gray-400"
                          >
                            No providers configured.
                          </td>
                        </tr>
                      ) : (
                        providerConfigs.map((provider) => (
                          <tr key={provider.id} className="hover:bg-gray-950">
                            <td className="px-6 py-4 font-medium text-white">
                              {provider.provider}
                            </td>
                            <td className="px-6 py-4">
                              <span
                                className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${provider.enabled ? "bg-green-900/30 text-green-400" : "bg-gray-700 text-gray-400"}`}
                              >
                                {provider.enabled ? "Enabled" : "Disabled"}
                              </span>
                            </td>
                            <td className="px-6 py-4 text-sm text-gray-300">
                              {provider.priority}
                            </td>
                            <td className="px-6 py-4 text-sm text-gray-300">
                              $
                              {(
                                provider.monthlyBudgetMicros / 1_000_000
                              ).toFixed(2)}
                            </td>
                            <td className="px-6 py-4 text-sm text-gray-300">
                              ${(provider.spentMicros / 1_000_000).toFixed(2)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}
