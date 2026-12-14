/**
 * @file region-map.ts
 * @description Fixed 10-region Neural Core anatomical map and pure helpers for
 *              mapping JARVIS agent names, SSE events, and tool names to brain regions.
 *
 * @responsibilities
 * - Define the 10 canonical brain regions (`router`, `planner`, `strategy`, `ops`,
 *   `finance`, `voice`, `synth`, `research`, `rag`, `tools`) with 3D coordinates & roles.
 * - Provide pure `mapAgentToRegion` and `mapSseEventToRegion` functions for live
 *   glass-box trace highlighting and unit testing.
 *
 * @author Divyesh
 * @created 2026-12-14
 */

export const BRAIN_REGION_IDS = [
  "router",
  "planner",
  "strategy",
  "ops",
  "finance",
  "voice",
  "synth",
  "research",
  "rag",
  "tools",
] as const;

export type BrainRegionId = (typeof BRAIN_REGION_IDS)[number];

export interface BrainRegionDef {
  id: BrainRegionId;
  label: string;
  shortLabel: string;
  anatomy: string;
  role: string;
  /** Normalized 3D coordinates inside the brain point cloud. */
  pos: readonly [number, number, number];
}

export const BRAIN_REGIONS: readonly BrainRegionDef[] = [
  {
    id: "router",
    label: "Router",
    shortLabel: "RTR",
    anatomy: "Prefrontal Gate",
    role: "Classifies intent, enforces safety guardrails, and dispatches specialists.",
    pos: [0.0, 0.25, 0.72],
  },
  {
    id: "planner",
    label: "Planner",
    shortLabel: "PLN",
    anatomy: "Dorsolateral Cortex",
    role: "Decomposes multi-step requests into parallel and sequential tasks.",
    pos: [-0.36, 0.42, 0.48],
  },
  {
    id: "strategy",
    label: "Strategy",
    shortLabel: "STR",
    anatomy: "Superior Frontal",
    role: "Aligns goals, career milestones, and long-horizon priorities.",
    pos: [0.36, 0.48, 0.4],
  },
  {
    id: "ops",
    label: "Ops",
    shortLabel: "OPS",
    anatomy: "Parietal Motor",
    role: "Manages daily tasks, habits, calendar agenda, routines, and inbox triage.",
    pos: [-0.48, 0.28, -0.05],
  },
  {
    id: "finance",
    label: "Finance",
    shortLabel: "FIN",
    anatomy: "Ventral Temporal",
    role: "Tracks expenses, income, loan payoff progress, and monthly targets.",
    pos: [0.5, -0.08, 0.12],
  },
  {
    id: "voice",
    label: "Voice",
    shortLabel: "VOX",
    anatomy: "Broca Area",
    role: "Handles live duplex voice sessions, speech synthesis, and audio turns.",
    pos: [-0.54, -0.05, 0.28],
  },
  {
    id: "synth",
    label: "Synth",
    shortLabel: "SYN",
    anatomy: "Wernicke Cortex",
    role: "Synthesizes specialist outputs into a single grounded response.",
    pos: [0.46, 0.22, -0.25],
  },
  {
    id: "research",
    label: "Research",
    shortLabel: "RSC",
    anatomy: "Occipital Lobe",
    role: "Runs web discovery, browser sessions, and external information gathering.",
    pos: [-0.24, 0.08, -0.72],
  },
  {
    id: "rag",
    label: "RAG / Brain",
    shortLabel: "RAG",
    anatomy: "Hippocampal Core",
    role: "Retrieves indexed notes, Second Brain docs, and semantic memory.",
    pos: [0.12, -0.14, -0.12],
  },
  {
    id: "tools",
    label: "Tools & Jobs",
    shortLabel: "TLS",
    anatomy: "Cerebellar Hub",
    role: "Executes pinned skills, background jobs, and external tool calls.",
    pos: [0.22, -0.44, -0.48],
  },
] as const;

export const BRAIN_REGION_BY_ID: Record<BrainRegionId, BrainRegionDef> =
  BRAIN_REGIONS.reduce(
    (acc, region) => {
      acc[region.id] = region;
      return acc;
    },
    {} as Record<BrainRegionId, BrainRegionDef>,
  );

/** Neural tracts connecting anatomically related regions. */
export const BRAIN_TRACTS: readonly (readonly [
  BrainRegionId,
  BrainRegionId,
])[] = [
  ["router", "planner"],
  ["router", "ops"],
  ["router", "rag"],
  ["planner", "strategy"],
  ["planner", "ops"],
  ["planner", "research"],
  ["planner", "tools"],
  ["strategy", "finance"],
  ["ops", "tools"],
  ["ops", "voice"],
  ["rag", "research"],
  ["rag", "synth"],
  ["research", "synth"],
  ["finance", "synth"],
  ["tools", "synth"],
  ["voice", "synth"],
];

const EXACT_AGENT_ALIASES: Record<string, BrainRegionId> = {
  router: "router",
  orchestrator: "router",
  triage: "router",
  state_query: "router",
  planner: "planner",
  plan: "planner",
  strategy: "strategy",
  goals: "strategy",
  career: "strategy",
  ops: "ops",
  tasks: "ops",
  habits: "ops",
  calendar: "ops",
  inbox: "ops",
  gmail: "ops",
  routines: "ops",
  schedule: "ops",
  finance: "finance",
  money: "finance",
  budget: "finance",
  voice: "voice",
  live_voice: "voice",
  tts: "voice",
  stt: "voice",
  synth: "synth",
  synthesizer: "synth",
  writer: "synth",
  research: "research",
  scout: "research",
  browser: "research",
  web: "research",
  rag: "rag",
  brain: "rag",
  memory: "rag",
  knowledge: "rag",
  obsidian: "rag",
  tools: "tools",
  skill: "tools",
  skills: "tools",
  job: "tools",
  jobs: "tools",
};

const KEYWORD_RULES: ReadonlyArray<{ pattern: RegExp; region: BrainRegionId }> =
  [
    {
      pattern:
        /\b(ops|tasks?|habits?|agenda|calendar|gmail|mail|inbox|routines?|reminders?)\b/,
      region: "ops",
    },
    {
      pattern:
        /\b(financ\w*|money|expenses?|income|loan|budget|spend|savings)\b/,
      region: "finance",
    },
    {
      pattern: /\b(voice|audio|speech|speak|tts|stt|whisper|kokoro|call)\b/,
      region: "voice",
    },
    {
      pattern:
        /\b(rag|retriev\w*|vector|embed\w*|memory|brain|obsidian|notes?|knowledge)\b/,
      region: "rag",
    },
    {
      pattern:
        /\b(research\w*|scout|search|web|browse\w*|scrape|fetch|crawl)\b/,
      region: "research",
    },
    {
      pattern: /\b(strateg\w*|goals?|career|milestones?|roadmap|life_os)\b/,
      region: "strategy",
    },
    { pattern: /\b(plan\w*|decompos\w*|schedule_plan)\b/, region: "planner" },
    {
      pattern:
        /\b(router|route|triage|orchestrat\w*|classif\w*|gate|state_query)\b/,
      region: "router",
    },
    {
      pattern: /\b(synth\w*|summar\w*|compos\w*|format|reply|draft)\b/,
      region: "synth",
    },
    {
      pattern: /\b(tools?|skills?|jobs?|exec|run|worker|artifact|code)\b/,
      region: "tools",
    },
  ];

/**
 * Maps an agent, tool, or step identifier to one of the 10 fixed Neural Core
 * brain regions. Returns `null` when no meaningful match exists.
 */
export function mapAgentToRegion(name?: string | null): BrainRegionId | null {
  if (!name) return null;
  const normalized = name
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/agent$/i, "")
    .replace(/[-.\s]+/g, "_")
    .replace(/^_+|_+$/g, "");

  if (!normalized) return null;

  if (normalized in EXACT_AGENT_ALIASES) {
    return EXACT_AGENT_ALIASES[normalized]!;
  }

  // Tokenized check so names like `FinanceSpecialistAgent` or `gmail_triage` match cleanly.
  const spaced = normalized.replace(/_/g, " ");
  for (const rule of KEYWORD_RULES) {
    if (rule.pattern.test(spaced)) {
      return rule.region;
    }
  }

  return null;
}

/**
 * Maps an incoming `/api/jarvis/chat` SSE event to the brain region that
 * should pulse in the canvas.
 */
export function mapSseEventToRegion(
  eventType: string,
  data: Record<string, unknown>,
): BrainRegionId | null {
  switch (eventType) {
    case "plan_created":
      return "planner";
    case "rag_retrieved":
      return "rag";
    case "agent_start":
    case "agent_done":
      return (
        mapAgentToRegion(typeof data.agent === "string" ? data.agent : null) ??
        "router"
      );
    case "tool_start":
      return (
        mapAgentToRegion(typeof data.name === "string" ? data.name : null) ??
        "tools"
      );
    case "step_start":
      return (
        mapAgentToRegion(typeof data.phase === "string" ? data.phase : null) ??
        mapAgentToRegion(typeof data.title === "string" ? data.title : null) ??
        "router"
      );
    case "token":
    case "done":
      return "synth";
    default:
      return null;
  }
}
