import type { EndpointReason } from "@/lib/audio-dsp";
import type {
  BrowserChoiceDto,
  BrowserLaunchedDto,
  SavedNoteDto,
  SkillSuggestionDto,
  TurnProposalDto,
} from "@/components/jarvis/types";
import type { LiveCallConfig } from "@/lib/voice-provider";

export type LiveEndpointReason = EndpointReason | "send-now";

export type VoiceState = "idle" | "listening" | "thinking" | "speaking";

export interface VoiceTurnResult {
  transcript: string;
  reply: string;
  runId?: string;
  model: string;
  agents?: string[];
  regions?: string[];
  proposals?: TurnProposalDto[];
  browserChoice?: BrowserChoiceDto | null;
  browserLaunched?: BrowserLaunchedDto | null;
  notesSaved?: SavedNoteDto[];
  skillSuggestion?: SkillSuggestionDto | null;
  voiceEngine?: string | null;
  focusApprove?: boolean;
  mediaAction?: Record<string, unknown> | null;
  jobListings?: Array<Record<string, unknown>> | null;
  turnId?: string | null;
}

export interface SpeechRecLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export interface SpeechRecEventLike {
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string; confidence?: number };
  }>;
}

export interface UseJarvisVoiceOptions {
  agentId: string;
  providerOverride: string | null;
  modelOverride: string | null;
  sessionId?: string | null;
  autoSpeak?: boolean;
  defaultLiveMode?: boolean;
  silenceDurationMs?: number;
  speechLocale?: string;
  liveCall?: Partial<LiveCallConfig>;
  onEnergy?: (rms: number) => void;
  onTurnResult?: (res: VoiceTurnResult) => void;
}
