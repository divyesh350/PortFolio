import type { BrainEdgeDto, BrainNodeDto } from "@/components/jarvis/types";
export const NODE_TYPES: Array<{
  id: BrainNodeDto["nodeType"];
  label: string;
  orbitLabel: string;
  glyph: string;
}> = [
  { id: "memory", label: "Memories", orbitLabel: "Memories", glyph: "●" },
  { id: "note", label: "Obsidian Notes", orbitLabel: "Obsidian", glyph: "■" },
  {
    id: "source",
    label: "Sources (Docs)",
    orbitLabel: "Sources",
    glyph: "◆",
  },
  { id: "life", label: "Life OS Goals", orbitLabel: "Life OS", glyph: "⬢" },
  { id: "hub", label: "Tags & Entities", orbitLabel: "Entities", glyph: "#" },
  { id: "ghost", label: "Unresolved", orbitLabel: "Ghosts", glyph: "◌" },
];
export const EDGE_TYPES: Array<{
  id: BrainEdgeDto["edgeType"];
  label: string;
}> = [
  { id: "sourced_from", label: "Sourced From" },
  { id: "wikilink", label: "Wikilinks" },
  { id: "semantic_similarity", label: "Semantic ≥74%" },
  { id: "shared_entity", label: "Shared Entity" },
  { id: "tagged_with", label: "Shared Tag" },
  { id: "life_hierarchy", label: "Life Hierarchy" },
  { id: "supersedes", label: "History" },
];
export const QUICK_RECALLS = [
  "What projects and skills are on my resume?",
  "Current goals and active priorities",
  "Active rules and personal preferences",
  "Recent architecture notes",
] as const;
