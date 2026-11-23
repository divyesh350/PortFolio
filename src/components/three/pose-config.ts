import type { ScenePose } from "@/types/three";

export type SectionPoseId =
  | "hero"
  | "work"
  | "skills"
  | "about"
  | "contact";

export const SECTION_POSES: Record<SectionPoseId, ScenePose> = {
  hero: { x: 0, y: 0, s: 1, ry: 0, op: 1, g: 1 },
  work: { x: -3.6, y: -0.4, s: 0.62, ry: 0.6, op: 0.22, g: 0.7 },
  skills: { x: 3.1, y: 0, s: 0.8, ry: -0.5, op: 0.85, g: 1 },
  about: { x: 0, y: 0.2, s: 0.75, ry: 0, op: 0.26, g: 0.8 },
  contact: { x: 0, y: 0, s: 1.12, ry: 0, op: 1, g: 1.7 },
};