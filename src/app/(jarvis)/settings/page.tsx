/**
 * @file page.tsx
 * @description JARVIS Settings.
 */

"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";

interface SettingsData {
  assistantName?: string;
  activeVoiceProvider?: string;
  activeVoiceId?: string;
  voiceCallAutoSend?: boolean;
  orchestrationMode?: string;
  maxParallelAgents?: number;
  ragTopK?: number;
  behaviorStyleTone?: string;
  behaviorWarmth?: string;
  behaviorEnthusiasm?: string;
  behaviorEmoji?: string;
  behaviorVisualAnswers?: string;
  behaviorHeadersLists?: string;
  voiceEngineMode?: string;
  liveVoiceStandbySec?: number;
  runtimePreset?: string;
  wikiAutoCompileEnabled?: boolean;
  tier1FastReadsEnabled?: boolean;
}

export default function SettingsPage() {
  const [saving, setSaving] = useState(false);
  const [formData, setFormData] = useState<SettingsData>({
    assistantName: "JARVIS",
    activeVoiceProvider: "edge",
    activeVoiceId: "",
    voiceCallAutoSend: true,
    orchestrationMode: "auto",
    maxParallelAgents: 4,
    ragTopK: 4,
    behaviorStyleTone: "efficient",
    behaviorWarmth: "default",
    behaviorEnthusiasm: "default",
    behaviorEmoji: "default",
    behaviorVisualAnswers: "default",
    behaviorHeadersLists: "default",
    voiceEngineMode: "classic",
    liveVoiceStandbySec: 25,
    runtimePreset: "auto",
    wikiAutoCompileEnabled: true,
    tier1FastReadsEnabled: true,
  });

  const fetchSettings = useCallback(async () => {
    try {
      const res = await fetch("/api/jarvis/settings");
      if (res.ok) {
        const data = await res.json();
        setFormData((prev) => ({ ...prev, ...data }));
      }
    } catch (error) {
      console.error("Failed to fetch settings:", error);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await fetchSettings();
    })();
  }, [fetchSettings]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);

    try {
      const res = await fetch("/api/jarvis/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      });

      if (res.ok) {
        alert("Settings saved!");
        fetchSettings();
      } else {
        alert("Failed to save settings");
      }
    } catch {
      alert("An error occurred");
    } finally {
      setSaving(false);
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
                <Link
                  href="/browser"
                  className="text-gray-400 hover:text-white"
                >
                  Browser
                </Link>
                <Link
                  href="/recruiter"
                  className="text-gray-400 hover:text-white"
                >
                  Recruiter
                </Link>
                <Link href="/settings" className="font-medium text-green-400">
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
          <h1 className="text-3xl font-bold text-white">Settings</h1>
          <p className="mt-1 text-gray-400">
            Configure JARVIS behavior and preferences
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-8">
          {/* Assistant */}
          <section className="rounded-xl border border-gray-800 bg-gray-900 p-6">
            <h2 className="mb-4 text-lg font-semibold text-white">Assistant</h2>
            <div className="space-y-4">
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-300">
                  Assistant Name
                </label>
                <input
                  type="text"
                  value={formData.assistantName}
                  onChange={(e) =>
                    setFormData({ ...formData, assistantName: e.target.value })
                  }
                  className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-300">
                    Voice Provider
                  </label>
                  <select
                    value={formData.activeVoiceProvider}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        activeVoiceProvider: e.target.value,
                      })
                    }
                    className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                  >
                    <option value="edge">Edge TTS</option>
                    <option value="murf">Murf</option>
                    <option value="kokoro">Kokoro (Local)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-300">
                    Voice Engine Mode
                  </label>
                  <select
                    value={formData.voiceEngineMode}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        voiceEngineMode: e.target.value,
                      })
                    }
                    className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                  >
                    <option value="classic">Classic</option>
                    <option value="gemini_live">Gemini Live</option>
                    <option value="local_kokoro">Local Kokoro</option>
                  </select>
                </div>
              </div>
              <div className="flex items-center gap-4">
                <label className="flex items-center gap-2 text-sm text-gray-300">
                  <input
                    type="checkbox"
                    checked={formData.voiceCallAutoSend}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        voiceCallAutoSend: e.target.checked,
                      })
                    }
                    className="rounded-sm border-gray-700 text-green-600 focus:ring-green-500"
                  />
                  Auto-send voice calls
                </label>
              </div>
            </div>
          </section>

          {/* Behavior */}
          <section className="rounded-xl border border-gray-800 bg-gray-900 p-6">
            <h2 className="mb-4 text-lg font-semibold text-white">
              Behavior & Personality
            </h2>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-300">
                  Style Tone
                </label>
                <select
                  value={formData.behaviorStyleTone}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      behaviorStyleTone: e.target.value,
                    })
                  }
                  className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                >
                  <option value="efficient">Efficient</option>
                  <option value="professional">Professional</option>
                  <option value="candid">Candid</option>
                  <option value="strict_coach">Strict Coach</option>
                  <option value="friendly">Friendly</option>
                  <option value="technical">Technical</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-300">
                  Warmth
                </label>
                <select
                  value={formData.behaviorWarmth}
                  onChange={(e) =>
                    setFormData({ ...formData, behaviorWarmth: e.target.value })
                  }
                  className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                >
                  <option value="default">Default</option>
                  <option value="more">More</option>
                  <option value="less">Less</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-300">
                  Enthusiasm
                </label>
                <select
                  value={formData.behaviorEnthusiasm}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      behaviorEnthusiasm: e.target.value,
                    })
                  }
                  className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                >
                  <option value="default">Default</option>
                  <option value="more">More</option>
                  <option value="less">Less</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-300">
                  Emoji Usage
                </label>
                <select
                  value={formData.behaviorEmoji}
                  onChange={(e) =>
                    setFormData({ ...formData, behaviorEmoji: e.target.value })
                  }
                  className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                >
                  <option value="default">Default</option>
                  <option value="more">More</option>
                  <option value="none">None</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-300">
                  Visual Answers
                </label>
                <select
                  value={formData.behaviorVisualAnswers}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      behaviorVisualAnswers: e.target.value,
                    })
                  }
                  className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                >
                  <option value="default">Default</option>
                  <option value="more">More</option>
                  <option value="minimal">Minimal</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-300">
                  Headers & Lists
                </label>
                <select
                  value={formData.behaviorHeadersLists}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      behaviorHeadersLists: e.target.value,
                    })
                  }
                  className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                >
                  <option value="default">Default</option>
                  <option value="structured">Structured</option>
                  <option value="prose">Prose</option>
                </select>
              </div>
            </div>
          </section>

          {/* Performance */}
          <section className="rounded-xl border border-gray-800 bg-gray-900 p-6">
            <h2 className="mb-4 text-lg font-semibold text-white">
              Performance & Orchestration
            </h2>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-300">
                  Orchestration Mode
                </label>
                <select
                  value={formData.orchestrationMode}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      orchestrationMode: e.target.value,
                    })
                  }
                  className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                >
                  <option value="auto">Auto</option>
                  <option value="sequential">Sequential</option>
                  <option value="parallel">Parallel</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-300">
                  Max Parallel Agents
                </label>
                <input
                  type="number"
                  min="1"
                  max="10"
                  value={formData.maxParallelAgents}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      maxParallelAgents: Number(e.target.value),
                    })
                  }
                  className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-300">
                  RAG Top K
                </label>
                <input
                  type="number"
                  min="1"
                  max="20"
                  value={formData.ragTopK}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      ragTopK: Number(e.target.value),
                    })
                  }
                  className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-300">
                  Runtime Preset
                </label>
                <select
                  value={formData.runtimePreset}
                  onChange={(e) =>
                    setFormData({ ...formData, runtimePreset: e.target.value })
                  }
                  className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                >
                  <option value="auto">Auto</option>
                  <option value="fast">Fast</option>
                  <option value="deep">Deep</option>
                  <option value="code">Code</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-300">
                  Live Voice Standby (sec)
                </label>
                <input
                  type="number"
                  min="5"
                  max="120"
                  value={formData.liveVoiceStandbySec}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      liveVoiceStandbySec: Number(e.target.value),
                    })
                  }
                  className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                />
              </div>
            </div>
          </section>

          {/* Advanced */}
          <section className="rounded-xl border border-gray-800 bg-gray-900 p-6">
            <h2 className="mb-4 text-lg font-semibold text-white">Advanced</h2>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <label className="flex items-center gap-2 text-sm text-gray-300">
                <input
                  type="checkbox"
                  checked={formData.wikiAutoCompileEnabled}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      wikiAutoCompileEnabled: e.target.checked,
                    })
                  }
                  className="rounded-sm border-gray-700 text-green-600 focus:ring-green-500"
                />
                Auto-compile Wiki
              </label>
              <label className="flex items-center gap-2 text-sm text-gray-300">
                <input
                  type="checkbox"
                  checked={formData.tier1FastReadsEnabled}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      tier1FastReadsEnabled: e.target.checked,
                    })
                  }
                  className="rounded-sm border-gray-700 text-green-600 focus:ring-green-500"
                />
                Tier-1 Fast Reads
              </label>
            </div>
          </section>

          {/* Save Button */}
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-green-600 px-6 py-3 font-medium text-white transition-colors hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Settings"}
            </button>
          </div>
        </form>
      </main>
    </div>
  );
}
