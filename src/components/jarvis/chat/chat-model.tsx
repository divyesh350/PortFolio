import type {
  BrowserChoiceDto,
  BrowserLaunchedDto,
  JobApplicationDto,
  MediaActionDto,
  SavedNoteDto,
  SkillSuggestionDto,
  TurnProposalDto,
} from "@/components/jarvis/types";
export interface ChatSessionDto {
  id: string;
  title: string;
  agentId: string;
  pinned: boolean;
  archived: boolean;
  messageCount?: number;
  lastMessageAt: string;
  createdAt: string;
}
export interface MessageMetadata {
  runId?: string;
  agents?: string[];
  regions?: string[];
  model?: string;
  needsClarification?: boolean;
  clarificationOptions?: string[];
  proposals?: TurnProposalDto[];
  browserChoice?: BrowserChoiceDto | null;
  browserLaunched?: BrowserLaunchedDto | null;
  notesSaved?: SavedNoteDto[];
  researchArtifactId?: string | null;
  skillSuggestion?: SkillSuggestionDto | null;
  jobListings?: JobApplicationDto[];
  mediaAction?: MediaActionDto | null;
}
export interface Message {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  metadata?: MessageMetadata | null;
  createdAt: string;
}
export const CHAT_SUGGESTIONS = [
  "Create a project 'Agency Leads' with 2 tasks and ₹5000 budget",
  "Find dental clinics in Bengaluru without a website & save to Obsidian",
  "Do any emails in my Gmail need my attention?",
  "Open browser to apply for jobs on LinkedIn",
] as const;
