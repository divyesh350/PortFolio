/**
 * @file knowledge-graph.tsx
 * @description Pure inline SVG radial knowledge graph for /admin/brain ("Everything your agent knows").
 *              Center node: active persona. Inner ring: memory categories (career, finance, habit,
 *              venture, personal) plus Goals and Habits from the profile snapshot. Outer ring:
 *              individual records capped around 40 nodes with "+N" overflow badges per group.
 *
 * @responsibilities
 * - Compute deterministic radial coordinates without any external physics library.
 * - Filter visible outer nodes dynamically by search query.
 * - Expose accessible SVG interactive nodes (role="button", tabIndex, Enter/Space activation).
 * - Notify parent BrainDashboard when a persona, category, memory, goal, or habit node is selected.
 *
 * @dependencies
 * - src/server/jarvis/memory-repository.ts: KnowledgeMemoryItem
 * - src/server/jarvis/persona-repository.ts: PersonaConfigItem
 * - src/server/jarvis/profile-repository.ts: UserProfileSnapshot
 *
 * @usedBy
 * - src/components/admin/brain/brain-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

"use client";

import type { KnowledgeMemoryItem } from "@/server/jarvis/memory-repository";
import type { PersonaConfigItem } from "@/server/jarvis/persona-repository";
import type { UserProfileSnapshot } from "@/server/jarvis/profile-repository";

export const MEMORY_CATEGORIES = [
  "career",
  "finance",
  "habit",
  "venture",
  "personal",
] as const;

export type SelectedGraphNode =
  | { kind: "persona" }
  | { kind: "category"; category: string }
  | { kind: "memory"; memory: KnowledgeMemoryItem }
  | { kind: "goals"; goalId?: string }
  | { kind: "habits"; habitId?: string };

interface KnowledgeGraphProps {
  activePersona: PersonaConfigItem;
  memories: KnowledgeMemoryItem[];
  profile: UserProfileSnapshot;
  searchQuery: string;
  selectedKey: string | null;
  onSelectNode: (key: string, target: SelectedGraphNode) => void;
}

interface InnerHub {
  key: string;
  label: string;
  groupType: "knowledge" | "goal" | "habit";
  items: Array<{
    key: string;
    label: string;
    fullLabel: string;
    target: SelectedGraphNode;
  }>;
  selectTarget: SelectedGraphNode;
}

const MAX_OUTER_NODES = 40;

function truncateLabel(text: string, max = 18): string {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1)}…`;
}

export function buildKnowledgeGraphData(
  memories: KnowledgeMemoryItem[],
  profile: UserProfileSnapshot,
  searchQuery: string,
) {
  const q = searchQuery.trim().toLowerCase();

  const matchesSearch = (text: string) => !q || text.toLowerCase().includes(q);

  const hubs: InnerHub[] = MEMORY_CATEGORIES.map((category) => {
    const catMemories = memories.filter(
      (m) =>
        m.category.toLowerCase() === category &&
        (matchesSearch(m.content) || matchesSearch(category)),
    );
    return {
      key: `hub:cat:${category}`,
      label: category.toUpperCase(),
      groupType: "knowledge" as const,
      selectTarget: { kind: "category", category },
      items: catMemories.map((m) => ({
        key: `mem:${m.id}`,
        label: truncateLabel(m.content, 16),
        fullLabel: m.content,
        target: { kind: "memory", memory: m },
      })),
    };
  });

  const matchedGoals = profile.goals.filter(
    (g) =>
      matchesSearch(g.title) ||
      matchesSearch(g.kind) ||
      (g.note ? matchesSearch(g.note) : false),
  );
  hubs.push({
    key: "hub:goals",
    label: "GOALS",
    groupType: "goal",
    selectTarget: { kind: "goals" },
    items: matchedGoals.map((g) => ({
      key: `goal:${g.id}`,
      label: truncateLabel(g.title, 16),
      fullLabel: g.title,
      target: { kind: "goals", goalId: g.id },
    })),
  });

  const matchedHabits = profile.habits.filter(
    (h) =>
      matchesSearch(h.name) ||
      (h.description ? matchesSearch(h.description) : false),
  );
  hubs.push({
    key: "hub:habits",
    label: "HABITS",
    groupType: "habit",
    selectTarget: { kind: "habits" },
    items: matchedHabits.map((h) => ({
      key: `habit:${h.id}`,
      label: truncateLabel(h.name, 16),
      fullLabel: h.name,
      target: { kind: "habits", habitId: h.id },
    })),
  });

  // Allocate outer-ring slots across hubs up to MAX_OUTER_NODES (~40)
  const totalItems = hubs.reduce((s, h) => s + h.items.length, 0);
  const perHubAllocations = hubs.map((hub) => {
    if (totalItems <= MAX_OUTER_NODES) return hub.items.length;
    const share = Math.floor((hub.items.length / totalItems) * MAX_OUTER_NODES);
    return hub.items.length > 0 ? Math.max(1, share) : 0;
  });

  let allocated = perHubAllocations.reduce((s, n) => s + n, 0);
  while (allocated > MAX_OUTER_NODES) {
    const maxIdx = perHubAllocations.reduce(
      (best, cur, idx, arr) => (cur > arr[best]! ? idx : best),
      0,
    );
    if (perHubAllocations[maxIdx]! <= 1) break;
    perHubAllocations[maxIdx]!--;
    allocated--;
  }

  let visibleOuterCount = 0;
  const renderedHubs = hubs.map((hub, idx) => {
    const cap = perHubAllocations[idx] ?? 0;
    const visible = hub.items.slice(0, cap);
    const overflow = Math.max(0, hub.items.length - visible.length);
    visibleOuterCount += visible.length + (overflow > 0 ? 1 : 0);
    return {
      ...hub,
      visibleItems: visible,
      overflowCount: overflow,
    };
  });

  return {
    hubs: renderedHubs,
    totalNodes: 1 + renderedHubs.length + visibleOuterCount,
    matchedCount: totalItems,
  };
}

export function KnowledgeGraph({
  activePersona,
  memories,
  profile,
  searchQuery,
  selectedKey,
  onSelectNode,
}: KnowledgeGraphProps) {
  const { hubs, totalNodes } = buildKnowledgeGraphData(
    memories,
    profile,
    searchQuery,
  );

  const cx = 420;
  const cy = 280;
  const innerRadius = 118;
  const outerRadius = 224;

  const hubColorToken = (groupType: InnerHub["groupType"]) => {
    if (groupType === "goal") return "var(--color-red)";
    if (groupType === "habit") return "var(--color-ink)";
    return "var(--color-arc)";
  };

  return (
    <div className="relative w-full overflow-hidden rounded-xl border border-line bg-bg/70">
      <svg
        viewBox="0 0 840 560"
        className="w-full h-auto block select-none"
        role="img"
        aria-label={`Radial knowledge graph with ${totalNodes} nodes centered on Persona v${activePersona.version}`}
      >
        {/* Concentric orbital guides */}
        <circle
          cx={cx}
          cy={cy}
          r={innerRadius}
          fill="none"
          stroke="var(--color-line)"
          strokeDasharray="3 5"
          strokeWidth={1}
        />
        <circle
          cx={cx}
          cy={cy}
          r={outerRadius}
          fill="none"
          stroke="var(--color-line)"
          strokeOpacity={0.55}
          strokeWidth={1}
        />

        {/* Spokes & Outer Nodes */}
        {hubs.map((hub, hubIdx) => {
          const hubAngle = (hubIdx / hubs.length) * Math.PI * 2 - Math.PI / 2;
          const hx = cx + Math.cos(hubAngle) * innerRadius;
          const hy = cy + Math.sin(hubAngle) * innerRadius;
          const sectorSpan = (Math.PI * 2) / hubs.length;
          const outerList = [
            ...hub.visibleItems,
            ...(hub.overflowCount > 0
              ? [
                  {
                    key: `${hub.key}:overflow`,
                    label: `+${hub.overflowCount}`,
                    fullLabel: `View all ${hub.items.length} ${hub.label.toLowerCase()} records`,
                    target: hub.selectTarget,
                    isOverflow: true,
                  },
                ]
              : []),
          ];

          const colorVar = hubColorToken(hub.groupType);
          const hubSelected = selectedKey === hub.key;

          return (
            <g key={hub.key}>
              {/* Center -> Hub edge */}
              <line
                x1={cx}
                y1={cy}
                x2={hx}
                y2={hy}
                stroke={hubSelected ? "var(--color-gold)" : colorVar}
                strokeOpacity={hubSelected ? 0.9 : 0.35}
                strokeWidth={hubSelected ? 1.8 : 1.1}
              />

              {/* Outer ring nodes in this sector */}
              {outerList.map((item, itemIdx) => {
                const count = outerList.length;
                const spread = Math.min(sectorSpan * 0.86, count * 0.24);
                const offset =
                  count === 1
                    ? 0
                    : -spread / 2 + (itemIdx / (count - 1)) * spread;
                const angle = hubAngle + offset;
                const ox = cx + Math.cos(angle) * outerRadius;
                const oy = cy + Math.sin(angle) * outerRadius;
                const isSelected = selectedKey === item.key;
                const isOverflow =
                  "isOverflow" in item && Boolean(item.isOverflow);

                return (
                  <g key={item.key}>
                    <line
                      x1={hx}
                      y1={hy}
                      x2={ox}
                      y2={oy}
                      stroke={isSelected ? "var(--color-gold)" : colorVar}
                      strokeOpacity={isSelected ? 0.95 : 0.28}
                      strokeWidth={isSelected ? 1.5 : 0.9}
                    />
                    <g
                      role="button"
                      tabIndex={0}
                      aria-label={item.fullLabel}
                      onClick={() => onSelectNode(item.key, item.target)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onSelectNode(item.key, item.target);
                        }
                      }}
                      className="cursor-pointer focus:outline-none"
                    >
                      <circle
                        cx={ox}
                        cy={oy}
                        r={isOverflow ? 14 : 9}
                        fill="var(--color-surface)"
                        stroke={isSelected ? "var(--color-gold)" : colorVar}
                        strokeWidth={isSelected ? 2.4 : 1.4}
                      />
                      {isOverflow ? (
                        <text
                          x={ox}
                          y={oy + 3.5}
                          textAnchor="middle"
                          fill="var(--color-gold)"
                          fontSize="10"
                          fontWeight="700"
                          fontFamily="monospace"
                        >
                          {item.label}
                        </text>
                      ) : (
                        <text
                          x={ox + (Math.cos(angle) >= 0 ? 13 : -13)}
                          y={oy + 3}
                          textAnchor={Math.cos(angle) >= 0 ? "start" : "end"}
                          fill={
                            isSelected
                              ? "var(--color-gold)"
                              : "var(--color-ink-body)"
                          }
                          fontSize="9.5"
                          fontFamily="monospace"
                        >
                          {item.label}
                        </text>
                      )}
                    </g>
                  </g>
                );
              })}

              {/* Inner Hub Node */}
              <g
                role="button"
                tabIndex={0}
                aria-label={`${hub.label} (${hub.items.length} items)`}
                onClick={() => onSelectNode(hub.key, hub.selectTarget)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectNode(hub.key, hub.selectTarget);
                  }
                }}
                className="cursor-pointer focus:outline-none"
              >
                <circle
                  cx={hx}
                  cy={hy}
                  r={24}
                  fill="var(--color-surface)"
                  stroke={hubSelected ? "var(--color-gold)" : colorVar}
                  strokeWidth={hubSelected ? 2.6 : 1.8}
                />
                <text
                  x={hx}
                  y={hy - 1}
                  textAnchor="middle"
                  fill="var(--color-ink)"
                  fontSize="9"
                  fontWeight="700"
                  fontFamily="monospace"
                >
                  {hub.label}
                </text>
                <text
                  x={hx}
                  y={hy + 10}
                  textAnchor="middle"
                  fill="var(--color-mute)"
                  fontSize="8.5"
                  fontFamily="monospace"
                >
                  {hub.items.length}
                </text>
              </g>
            </g>
          );
        })}

        {/* Center Persona Node */}
        <g
          role="button"
          tabIndex={0}
          aria-label={`Active Persona v${activePersona.version}`}
          onClick={() => onSelectNode("persona", { kind: "persona" })}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onSelectNode("persona", { kind: "persona" });
            }
          }}
          className="cursor-pointer focus:outline-none"
        >
          <circle
            cx={cx}
            cy={cy}
            r={38}
            fill="var(--color-surface)"
            stroke="var(--color-gold)"
            strokeWidth={selectedKey === "persona" ? 3.2 : 2.2}
          />
          <text
            x={cx}
            y={cy - 3}
            textAnchor="middle"
            fill="var(--color-gold)"
            fontSize="11"
            fontWeight="800"
            fontFamily="monospace"
          >
            PERSONA
          </text>
          <text
            x={cx}
            y={cy + 12}
            textAnchor="middle"
            fill="var(--color-ink)"
            fontSize="10"
            fontFamily="monospace"
          >
            v{activePersona.version}
          </text>
        </g>
      </svg>
    </div>
  );
}
