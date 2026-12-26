import {
  DEFAULT_FALLBACK_CONFIG,
  type FallbackConfig,
} from "@/lib/voice-provider";
export interface SecretItem {
  keyName: string;
  envName: string;
  category: string;
  label: string;
  hint: string;
  testable: boolean;
  configured: boolean;
  source: "db" | "env" | "none";
  lastFour: string | null;
  lastTestStatus: string | null;
}
export interface SwarmSettings {
  mode: string;
}
export interface DecisionIntelligenceSettings {
  mode: string;
  choiceConfidenceThreshold: number;
  noulThreshold: number;
  scoreMinThreshold: number;
  timeoutSec: number;
  enableFlashBenchmark: boolean;
  lowConfidenceEscalate: boolean;
}

export interface SettingsData {
  assistantName: string;
  activeVoiceProvider: string;
  activeVoiceId: string;
  voiceCallAutoSend: boolean;
  orchestrationMode: string;
  maxParallelAgents: number;
  ragTopK: number;
  behaviorStyleTone: string;
  behaviorWarmth: string;
  behaviorEnthusiasm: string;
  behaviorEmoji: string;
  behaviorVisualAnswers: string;
  behaviorHeadersLists: string;
  voiceEngineMode: string;
  liveVoiceStandbySec: number;
  runtimePreset: string;
  wikiAutoCompileEnabled: boolean;
  tier1FastReadsEnabled: boolean;
  llmRotationPolicy: string;
  agentModelOverrides: Record<string, { provider?: string; model?: string }>;
  gmailMonitorEnabled: boolean;
  gmailPollMinutes: number;
  requireApprovalForCrud: boolean;
  defaultBrowserProvider: string;
  primaryTimezone: string;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  proactiveBriefingEnabled: boolean;
  proactiveBriefingTime: string;
  proactiveOverdueNudgeEnabled: boolean;
  proactiveJobFollowupEnabled: boolean;
  proactiveTelegramEnabled: boolean;
  skillLearningEnabled: boolean;
  editableApprovalsEnabled: boolean;
  googleConnectedEmail?: string | null;
  murfMonthlyCharCap: number;
  reserveMurfForLiveCall: boolean;
  pairedEdgeVoiceId: string;
  voiceFallbackConfig: FallbackConfig;
  decisionIntelligence: DecisionIntelligenceSettings;
  swarm: SwarmSettings;
}
export const DEFAULT_SETTINGS: SettingsData = {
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
  llmRotationPolicy: "free_first_best",
  agentModelOverrides: {},
  gmailMonitorEnabled: false,
  gmailPollMinutes: 15,
  requireApprovalForCrud: true,
  defaultBrowserProvider: "ask",
  primaryTimezone: "Asia/Kolkata",
  quietHoursEnabled: true,
  quietHoursStart: "22:30",
  quietHoursEnd: "07:30",
  proactiveBriefingEnabled: true,
  proactiveBriefingTime: "08:30",
  proactiveOverdueNudgeEnabled: true,
  proactiveJobFollowupEnabled: true,
  proactiveTelegramEnabled: true,
  skillLearningEnabled: false,
  editableApprovalsEnabled: true,
  murfMonthlyCharCap: 100000,
  reserveMurfForLiveCall: false,
  pairedEdgeVoiceId: "en-IN-NeerjaNeural",
  voiceFallbackConfig: DEFAULT_FALLBACK_CONFIG,
  decisionIntelligence: {
    mode: "shadow",
    choiceConfidenceThreshold: 0.72,
    noulThreshold: 0.78,
    scoreMinThreshold: 1.5,
    timeoutSec: 2.5,
    enableFlashBenchmark: false,
    lowConfidenceEscalate: true,
  },
  swarm: {
    mode: "off",
  },
};
export const SECRET_CATEGORIES = [
  { id: "all", label: "All Keys" },
  { id: "llm", label: "AI / LLM" },
  { id: "research", label: "Research & Search" },
  { id: "browser", label: "Browser Cloud" },
  { id: "voice", label: "Voice" },
  { id: "workspace", label: "Google OAuth" },
  { id: "channels", label: "Telegram" },
  { id: "storage", label: "Backblaze B2" },
] as const;
export const VOICE_PROVIDER_LABELS: Record<string, string> = {
  "fish-audio": "Fish Audio",
  murf: "Murf AI",
  elevenlabs: "ElevenLabs",
  openai: "OpenAI",
  azure: "Azure Speech",
  google: "Google TTS",
  "edge-tts": "Edge TTS (free)",
};
export function apiVoiceProvider(stored: string): string {
  if (!stored || stored === "auto") return "edge-tts";
  if (stored === "edge") return "edge-tts";
  return stored;
}
export function voiceOptionKey(provider: string, voiceId: string): string {
  return `${apiVoiceProvider(provider)}::${voiceId}`;
}
