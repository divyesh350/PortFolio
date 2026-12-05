/**
 * @file particle-sphere.ts
 * @description Shared Three.js spherical point-cloud builder used by both the Brain
 *              corner GLTF viewer and the smaller live-call VoiceOrb without loading
 *              a second copy of the 850KB GLTF asset on Center.
 *
 * @responsibilities
 * - Generate a Fibonacci-distributed 3D point-cloud sphere with subtle multi-shell depth.
 * - Color points exclusively from monochrome Command Deck CSS tokens (--cd-text and --cd-muted).
 * - Provide smooth idle rotation, pointer-nudge response, and audio-amplitude scaling.
 * - Dispose geometries, materials, and textures cleanly on unmount.
 *
 * @dependencies
 * - three: WebGL buffer geometry, points, textures
 * - src/lib/design-colors.ts: cssVarToHex
 *
 * @usedBy
 * - src/components/admin/brain/particle-globe.tsx
 * - src/components/admin/jarvis/voice-orb.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

"use client";

import * as THREE from "three";
import { cssVarToHex } from "@/lib/design-colors";

export interface ParticleSphereOptions {
  count?: number;
  radius?: number;
  basePointSize?: number;
  arcRatio?: number;
}

export interface ParticleSphereHandle {
  points: THREE.Points;
  update: (
    elapsedSeconds: number,
    options?: {
      amplitude?: number;
      pointerX?: number;
      pointerY?: number;
      reducedMotion?: boolean;
    },
  ) => void;
  dispose: () => void;
}

function createGlowSpriteTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const half = size / 2;
  const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
  gradient.addColorStop(0, "rgba(255, 255, 255, 1)");
  gradient.addColorStop(0.35, "rgba(255, 255, 255, 0.85)");
  gradient.addColorStop(0.7, "rgba(255, 255, 255, 0.22)");
  gradient.addColorStop(1, "rgba(255, 255, 255, 0)");

  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

/**
 * Generates a Three.js Points sphere colored with --cd-text and --cd-muted.
 */
export function createParticleSphereField(
  options?: ParticleSphereOptions,
): ParticleSphereHandle {
  const count = options?.count ?? 2800;
  const radius = options?.radius ?? 1;
  const basePointSize = options?.basePointSize ?? 0.045;
  const arcRatio = options?.arcRatio ?? 0.78;

  const arcColor = new THREE.Color(cssVarToHex("--cd-text"));
  const secondaryColor = new THREE.Color(cssVarToHex("--cd-muted"));

  const positions = new Float32Array(count * 3);
  const basePositions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const phases = new Float32Array(count);

  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count;
    const y = 1 - 2 * t;
    const ringRadius = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * i;

    // Slight shell thickness variation for organic depth
    const shell = radius * (0.88 + 0.16 * ((Math.sin(i * 12.9898) + 1) * 0.5));

    const x = Math.cos(theta) * ringRadius * shell;
    const py = y * shell;
    const z = Math.sin(theta) * ringRadius * shell;

    const idx = i * 3;
    positions[idx] = x;
    positions[idx + 1] = py;
    positions[idx + 2] = z;

    basePositions[idx] = x;
    basePositions[idx + 1] = py;
    basePositions[idx + 2] = z;

    phases[i] = (i % 97) * 0.064;

    const useArc = (i % 100) / 100 < arcRatio;
    const color = useArc ? arcColor : secondaryColor;
    const brightness = useArc ? 0.85 + 0.15 * (i % 3) * 0.5 : 0.95;

    colors[idx] = color.r * brightness;
    colors[idx + 1] = color.g * brightness;
    colors[idx + 2] = color.b * brightness;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));

  const spriteTexture = createGlowSpriteTexture();

  const material = new THREE.PointsMaterial({
    size: basePointSize,
    map: spriteTexture ?? undefined,
    vertexColors: true,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    sizeAttenuation: true,
  });

  const points = new THREE.Points(geometry, material);

  let smoothEnergy = 0;
  let smoothPointerX = 0;
  let smoothPointerY = 0;

  const update: ParticleSphereHandle["update"] = (elapsedSeconds, state) => {
    const amplitude = Math.min(1, Math.max(0, state?.amplitude ?? 0));
    const pointerX = state?.pointerX ?? 0;
    const pointerY = state?.pointerY ?? 0;
    const reducedMotion = Boolean(state?.reducedMotion);

    smoothEnergy += (amplitude - smoothEnergy) * 0.18;
    smoothPointerX += (pointerX - smoothPointerX) * 0.08;
    smoothPointerY += (pointerY - smoothPointerY) * 0.08;

    material.size = basePointSize * (1 + smoothEnergy * 0.95);
    material.opacity = Math.min(1, 0.82 + smoothEnergy * 0.18);

    if (reducedMotion) {
      points.rotation.y = smoothPointerX * 0.25;
      points.rotation.x = smoothPointerY * 0.2;
      return;
    }

    const spinRate = 0.18 + smoothEnergy * 0.75;
    points.rotation.y = elapsedSeconds * spinRate + smoothPointerX * 0.45;
    points.rotation.x =
      Math.sin(elapsedSeconds * 0.35) * 0.12 + smoothPointerY * 0.35;

    const posAttr = geometry.getAttribute("position") as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const breatheAmp = 0.025 + smoothEnergy * 0.14;

    for (let i = 0; i < count; i++) {
      const idx = i * 3;
      const bx = basePositions[idx]!;
      const by = basePositions[idx + 1]!;
      const bz = basePositions[idx + 2]!;
      const wave =
        1 +
        Math.sin(elapsedSeconds * (1.8 + smoothEnergy * 3.5) + phases[i]!) *
          breatheAmp;

      arr[idx] = bx * wave + smoothPointerX * radius * 0.04;
      arr[idx + 1] = by * wave - smoothPointerY * radius * 0.04;
      arr[idx + 2] = bz * wave;
    }
    posAttr.needsUpdate = true;
  };

  const dispose = () => {
    geometry.dispose();
    material.dispose();
    spriteTexture?.dispose();
  };

  return { points, update, dispose };
}
