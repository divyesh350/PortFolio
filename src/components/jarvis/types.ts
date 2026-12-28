/**
 * @file types.ts
 * @description Shared TypeScript contracts for JARVIS Neural Core Today HUD,
 *              Live SSE Telemetry, Connected Tools Registry, and Brain Memory Graph.
 *
 * @author Divyesh
 * @created 2026-12-15
 */

export type BrainRegionId =
  | "router"
  | "planner"
  | "strategy"
  | "ops"
  | "finance"
  | "voice"
  | "synth"
  | "research"
  | "rag"
  | "tools";

export interface ExecutionRunDto {
  id: string;
  sessionId?: string | null;
  triggerType: string;
  triggerRefId: string | null;
  title: string;
  status: "running" | "completed" | "failed" | "awaiting_approval" | string;
  activeRegion: BrainRegionId | string | null;
  summary: string | null;
  latencyMs: number | null;
  startedAt: string | null;
  endedAt: string | null;
}

export interface ToolCallEventDto {
  id: string;
  runId: string;
  sequence: number;
  eventType: string;
  regionId: BrainRegionId | string;
  toolId: string | null;
  toolName: string | null;
  orbitId: string | null;
  status: string;
  summary: string;
  payload?: Record<string, unknown> | null;
  latencyMs: number | null;
  createdAt: string | null;
  traceId?: string | null;
  spanId?: string | null;
  phase?: string | null;
  provider?: string | null;
  model?: string | null;
  tokens?: number | null;
  retryReason?: string | null;
  receiptId?: string | null;
}

export interface SubToolSpec {
  name: string;
  kind: string;
  approval: boolean;
}

export interface ConnectedToolDto {
  id: string;
  name: string;
  category: string;
  regionId: BrainRegionId | string;
  orbitId: string;
  orbitLabel: string;
  status: "connected" | "running" | "degraded" | "unconfigured" | string;
  isRunning: boolean;
  healthDetail: string;
  metricLabel: string;
  href: string;
  tools: SubToolSpec[];
  activeToolName: string | null;
  activeSummary: string | null;
  runsToday: number;
  lastRunAt: string | null;
  lastRunStatus: string | null;
  lastSummary: string | null;
}

export interface ConnectedToolsSnapshot {
  connectors: ConnectedToolDto[];
  summary: {
    total: number;
    connected: number;
    running: number;
    degraded: number;
    unconfigured: number;
    runsTodayTotal: number;
  };
}

export interface OrbitBranchGroup {
  label: string;
  items: string[];
}

export interface OrbitItemDto {
  id: string;
  label: string;
  title: string;
  category: string;
  description: string;
  href: string;
  toolId: string;
  actionKind: string | null;
  branches: OrbitBranchGroup[];
}

export interface TodayRoutineDto {
  id: string;
  name: string;
  timeIst: string;
  kind: string;
  isSystem: boolean;
  skillSlug: string | null;
  lastRunAt: string | null;
  lastRunStatus: string | null;
}

export interface TodaySkillDto {
  id: string;
  slug: string;
  name: string;
  category: string;
  description: string;
  lastRunAt: string | null;
  lastRunStatus: string | null;
}

export interface PendingProposalDto {
  id: string;
  source: string;
  kind: string;
  summary: string;
  payload?: Record<string, unknown>;
  payloadHash?: string;
  revision?: number;
  status: string;
  expiresAt: string;
  createdAt: string;
}

export interface TurnProposalDto {
  payload?: Record<string, unknown>;
  proposalId: string;
  kind: string;
  summary: string;
  entity?: string;
  operation?: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  batchGroupId?: string;
  status: string;
  revision?: number;
  payloadHash?: string;
}

export interface BrowserProviderOptionDto {
  id: string;
  name: string;
  configured: boolean;
  cost: string;
  bestFor: string;
  recommended: boolean;
  missingKey?: string | null;
}

export interface BrowserChoiceDto {
  url: string;
  site: string;
  sessionKind: string;
  goalPrompt?: string;
  recommended: string;
  hasSavedCookies: boolean;
  options: BrowserProviderOptionDto[];
}

export interface BrowserLaunchedDto {
  ok: boolean;
  sessionId: string;
  provider: string;
  site: string;
  url: string;
  mode: string;
  hasSavedCookies?: boolean;
}

export interface SkillSuggestionDto {
  proposalId: string;
  slug: string;
  name: string;
  category: string;
  description: string;
  question: string;
}

export interface SavedNoteDto {
  relativePath: string;
  title?: string;
  projectLink?: {
    ok?: boolean;
    projectTitle?: string;
    projectHubPath?: string;
  } | null;
}

export interface GmailTriageDto {
  threadId?: string;
  id: string;
  gmailMessageId: string;
  sender: string;
  subject: string;
  snippet: string | null;
  receivedAt: string | null;
  urgency: string;
  requiresAttention: boolean;
  aiSummary: string | null;
  suggestedAction: string | null;
  status: string;
}

export interface AgentSpecDto {
  id: string;
  name: string;
  role: string;
  regionId: string;
  orbitId: string;
  description: string;
}

export interface ProviderModelGroupDto {
  privateAllowed?: boolean;
  billingConfirmed?: boolean | null;
  id: string;
  label: string;
  configured: boolean;
  models: Array<{
    provider: string;
    modelId: string;
    label: string;
    tier: string;
    qualityScore: number;
    supportsTools: boolean;
  }>;
}

export interface TodaySnapshotDto {
  generatedAt?: string;
  cards?: Record<
    string,
    { status: "ok" | "empty" | "error"; freshness: string; href: string }
  >;
  briefing?: {
    day: string;
    overdue: number;
    dueToday: number;
    upcoming: number;
    reminders: number;
  };
  assistantName: string;
  timezones: string[];
  pulse: {
    tasks: { completed: number; total: number };
    habits: { completed: number; total: number };
    budget: { spentPaise: number; limitPaise: number; percent: number };
    memory: {
      activeMemories: number;
      indexedNotes: number;
      pendingProposals: number;
    };
  };
  routines: TodayRoutineDto[];
  tools: ConnectedToolsSnapshot;
  skills: TodaySkillDto[];
  pendingProposals: PendingProposalDto[];
  gmailAttention?: GmailTriageDto[];
  orbitItems: OrbitItemDto[];
  telemetry: {
    activeRuns: ExecutionRunDto[];
    recentEvents: ToolCallEventDto[];
  };
}

export interface BrainNodeDto {
  id: string;
  rawId?: string;
  nodeType: "memory" | "note" | "source" | "life" | "hub" | "ghost";
  subType: string;
  label: string;
  sublabel?: string;
  content?: string;
  category: string;
  kind: string;
  entityKey?: string | null;
  sourceType?: string;
  sourceRef?: string | null;
  isPublic: boolean;
  isActive: boolean;
  supersededById?: string | null;
  hasEmbedding?: boolean;
  tags?: string[];
  wikilinks?: string[];
  chunkCount?: number;
  degree?: number;
  createdAt?: string;
}

export interface BrainEdgeDto {
  id: string;
  source: string;
  target: string;
  edgeType:
    | "sourced_from"
    | "wikilink"
    | "supersedes"
    | "shared_entity"
    | "tagged_with"
    | "semantic_similarity"
    | "life_hierarchy";
  label: string;
  weight: number;
  directed: boolean;
}

export interface BrainGraphDto {
  nodes: BrainNodeDto[];
  edges: BrainEdgeDto[];
  stats: {
    totalNodes: number;
    totalEdges: number;
    memoriesCount: number;
    notesCount: number;
    sourcesCount: number;
    lifeCount: number;
    hubsCount: number;
    edgeCounts: Record<string, number>;
  };
}

export interface BrainNodeReferenceDto {
  kind: string;
  title: string;
  pathOrId: string;
  excerpt: string;
  href: string | null;
}

export interface BrainNodeLinkDto {
  direction: "inbound" | "outbound";
  edgeType: BrainEdgeDto["edgeType"];
  label: string;
  weight: number;
  node: {
    id: string;
    nodeType: BrainNodeDto["nodeType"];
    label: string;
    sublabel?: string;
  };
}

export interface BrainNodeDetailDto {
  node: BrainNodeDto & {
    embeddingModel?: string;
    dimensions?: number;
    expiresAt?: string | null;
  };
  references: BrainNodeReferenceDto[];
  links: BrainNodeLinkDto[];
}

export interface BrainRetrieveResultDto {
  query: string;
  matchedNodeIds: string[];
  results: Array<{
    nodeId: string;
    id: string;
    title: string | null;
    content: string;
    category: string;
    sourceType: string;
    sourceRef: string | null;
    score: number;
    isPublic: boolean;
  }>;
}

export interface MediaTrackDto {
  videoId: string;
  title: string;
  url: string;
  query?: string;
}

export interface MediaStateDto {
  status: "idle" | "playing" | "paused" | "stopped";
  currentTrack?: MediaTrackDto | null;
  queue?: MediaTrackDto[];
  currentIndex?: number;
  volume?: number;
  progressSec?: number;
  durationSec?: number;
  lastEvent?: string;
}

export interface MediaActionDto {
  action: string;
  track?: MediaTrackDto | null;
  volume?: number;
  state?: MediaStateDto;
}

export interface JobApplicationDto {
  id: string;
  company: string;
  role: string;
  location: string | null;
  workMode: string | null;
  source: string;
  jobUrl?: string | null;
  canonicalUrl?: string | null;
  applicationUrl?: string | null;
  matchScore: number;
  matchReasons: string[];
  missingSkills?: string[];
  salaryRange?: string | null;
  postingDate?: string | null;
  possiblyStale?: boolean | null;
  status: string;
  coverNote: string | null;
  draftAnswers?: Record<string, string> | null;
  notes: string | null;
  followUpAt: string | null;
  appliedAt: string | null;
  createdAt: string;
}

export interface ProactiveNotificationDto {
  id: string;
  kind: string;
  title: string;
  body: string;
  priority?: string;
  severity?: string;
  actionHref: string | null;
  createdAt: string;
}
