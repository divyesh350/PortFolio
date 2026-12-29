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
  isTemporary?: boolean;
  memoryEnabled?: boolean;
  messageCount?: number;
  lastMessageAt: string;
  createdAt: string;
}

export interface MemoryReceiptItemDto {
  id?: string;
  subjectKey?: string;
  title?: string;
  content?: string;
  factType?: string;
  status: string;
  ingestStatus?: string;
  evidenceQuote?: string;
  reason?: string;
  supersededId?: string | null;
  conflictWithId?: string | null;
}

export interface MemoryReceiptDto {
  status: string;
  reason?: string;
  savedCount: number;
  needsReviewCount: number;
  skippedCount: number;
  failedCount: number;
  embeddingStatus?: string;
  workerQueue?: string;
  items: MemoryReceiptItemDto[];
  messageId?: string | null;
  sessionId?: string | null;
}

export interface MemoryFactDto {
  id: string;
  title: string;
  content: string;
  category: string;
  kind: string;
  factType: string;
  status: string;
  subjectKey?: string | null;
  confidence?: number | null;
  effectiveDate?: string | null;
  sourceMessageId?: string | null;
  sourceRef?: string | null;
  sourceType: string;
  evidenceQuote?: string | null;
  ingestStatus: string;
  isActive: boolean;
  isPublic: boolean;
  supersededById?: string | null;
  hasEmbedding: boolean;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface MessageMetadata {
  blocks?: unknown;
  runId?: string;
  agents?: string[];
  regions?: string[];
  model?: string;
  streamed?: boolean;
  providerUnavailable?: boolean;
  contextBudget?: Record<string, unknown> | null;
  memoryReceipt?: MemoryReceiptDto | null;
  backgroundQueued?: number;
  swarmRunId?: string;
  swarmPending?: boolean;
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
  clientTurnId?: string | null;
  deliveryState?: "sending" | "sent" | "failed";
  errorMessage?: string | null;
  memoryStatus?: string | null;
  memoryReceipt?: MemoryReceiptDto | null;
  metadata?: MessageMetadata | null;
  createdAt: string;
}

export const CHAT_SUGGESTIONS = [
  "I want to explain my profile over a few sections — just acknowledge until I say done.",
  "Help me plan my monthly budget without creating any ledger transactions yet.",
  "Check what you remember about my current goals and mark any unknowns.",
  "Research two topics in the background while we keep talking.",
] as const;
