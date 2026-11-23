import type { ScenePose } from "@/types/three";

export type SectionPoseId =
  | "hero"
  | "work"
  | "experience"
  | "skills"
  | "about"
  | "contact";

export const SECTION_POSES: Record<SectionPoseId, ScenePose> = {
  hero: { x: 0, y: 0, s: 1, ry: 0, op: 1, g: 1 },
  work: { x: -3.6, y: -0.4, s: 0.62, ry: 0.6, op: 0.22, g: 0.7 },
  experience: { x: 2.4, y: 0.1, s: 0.72, ry: -0.35, op: 0.32, g: 0.85 },
  skills: { x: 3.1, y: 0, s: 0.8, ry: -0.5, op: 0.85, g: 1 },
  about: { x: 0, y: 0.2, s: 0.75, ry: 0, op: 0.26, g: 0.8 },
  contact: { x: 0, y: 0, s: 1.12, ry: 0, op: 1, g: 1.7 },
};

export const MOBILE_SECTION_POSES: Record<SectionPoseId, ScenePose> = {
  hero: { x: 0, y: 0.15, s: 0.85, ry: 0, op: 0.55, g: 0.85 },
  work: { x: 0, y: 0.1, s: 0.5, ry: 0.25, op: 0.12, g: 0.5 },
  experience: { x: 0, y: 0.05, s: 0.55, ry: -0.15, op: 0.15, g: 0.55 },
  skills: { x: 0, y: 0, s: 0.65, ry: -0.2, op: 0.35, g: 0.7 },
  about: { x: 0, y: 0.1, s: 0.6, ry: 0, op: 0.14, g: 0.6 },
  contact: { x: 0, y: 0, s: 0.9, ry: 0, op: 0.5, g: 1.2 },
};