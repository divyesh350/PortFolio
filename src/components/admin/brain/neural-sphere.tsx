/**
 * @file neural-sphere.tsx
 * @description Three.js neural sphere — the central visual map of all knowledge chunks.
 *              1000 particles arranged in 7 semantic clusters with animated retrieval pulses.
 *              Click a particle to open the Retrieve tab with that chunk pre-selected.
 *
 * @responsibilities
 * - Render 1000 particles in deterministic semantic clusters (career, skills, finance, habits, goals, persona, vault, resume, projects)
 * - Draw subtle edges between nearby particles
 * - Animate retrieval pipeline: vector candidates pulse → lexical → fused → kept chunks fly to center
 * - Handle drag rotate, click-to-inspect, hover tooltip
 * - Respect prefers-reduced-motion
 *
 * @dependencies
 * - three: WebGL renderer, scene, camera, points, buffer geometry
 * - react: useEffect, useRef, useMemo, useState
 * - src/components/admin/brain/knowledge-graph.tsx: buildKnowledgeGraphData (for cluster definitions)
 *
 * @usedBy
 * - src/components/admin/brain/brain-page-client.tsx
 *
 * @author Divyesh
 * @created 2026-12-14
 */

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { KnowledgeMemoryItem } from "@/server/jarvis/memory-repository";
import type { UserProfileSnapshot } from "@/server/jarvis/profile-repository";
import type { BrainPersonaRuleEntry } from "./knowledge-uploader";
import { buildKnowledgeGraphData } from "./knowledge-graph";

interface NeuralSphereProps {
  memories: KnowledgeMemoryItem[];
  profile: UserProfileSnapshot;
  rules: BrainPersonaRuleEntry[];
  searchQuery: string;
  onParticleClick: (memory: KnowledgeMemoryItem) => void;
  onPipelineStart: (stages: PipelineStage[]) => void;
  onPipelineProgress: (stageIndex: number, particleIndices: number[]) => void;
  onPipelineComplete: (keptIndices: number[]) => void;
  reducedMotion: boolean;
}

interface PipelineStage {
  name: string;
  color: string;
}

const CLUSTER_DEFS = [
  { name: "career", color: 0x22c55e, angle: 0.2, count: 120 }, // emerald
  { name: "skills", color: 0x06b6d4, angle: -0.7, count: 110 }, // cyan
  { name: "finance", color: 0xef4444, angle: 0.9, count: 100 }, // red
  { name: "habits", color: 0x64748b, angle: -0.9, count: 90 }, // slate
  { name: "goals", color: 0xf59e0b, angle: 0.5, count: 100 }, // amber
  { name: "persona", color: 0xffffff, angle: 0, count: 130 }, // white (core)
  { name: "vault", color: 0x14b8a6, angle: -0.3, count: 80 }, // teal
  { name: "resume", color: 0xeab308, angle: 0.75, count: 100 }, // yellow
  { name: "projects", color: 0x8b5cf6, angle: -0.35, count: 100 }, // violet
] as const;

const TOTAL_PARTICLES = 1000;
const SPHERE_RADIUS = 1.0;
const EDGE_DISTANCE_THRESHOLD = 0.22;

export function NeuralSphere({
  memories,
  profile,
  rules,
  searchQuery,
  onParticleClick,
  onPipelineStart,
  onPipelineProgress,
  onPipelineComplete,
  reducedMotion,
}: NeuralSphereProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const particlesRef = useRef<THREE.Points | null>(null);
  const edgesRef = useRef<THREE.LineSegments | null>(null);
  const animationIdRef = useRef<number>(0);
  const hoveredIndexRef = useRef<number | null>(null);
  const particleDataRef = useRef<ParticleData[]>([]);
  const pipelineActiveRef = useRef(false);

  // Build particle positions from memory clusters
  const { hubs } = useMemo(
    () => buildKnowledgeGraphData(memories, profile, searchQuery, rules),
    [memories, profile, searchQuery, rules],
  );

  const [_width, setWidth] = useState(0);
  const [_height, setHeight] = useState(0);

  // Initialize particle system
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const w = container.clientWidth;
    const h = container.clientHeight;
    setWidth(w);
    setHeight(h);

    // Scene
    const scene = new THREE.Scene();
    sceneRef.current = scene;

    // Camera
    const camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 100);
    camera.position.set(0, 0, 2.8);
    cameraRef.current = camera;

    // Renderer
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(w, h);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    rendererRef.current = renderer;
    container.appendChild(renderer.domElement);

    // Particles geometry
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(TOTAL_PARTICLES * 3);
    const colors = new Float32Array(TOTAL_PARTICLES * 3);
    const sizes = new Float32Array(TOTAL_PARTICLES);
    const clusterIds = new Float32Array(TOTAL_PARTICLES);
    const memoryIndices = new Float32Array(TOTAL_PARTICLES); // -1 for non-memory particles

    const particleData: ParticleData[] = [];

    // Generate particles in clusters
    let particleIdx = 0;
    let memoryIdx = 0;

    // First, create cluster center particles (hubs)
    hubs.forEach((hub, hubIdx) => {
      const clusterDef =
        CLUSTER_DEFS.find((c) => c.name === hub.key.replace("hub:cat:", "")) ??
        CLUSTER_DEFS[0];
      const hubCount = Math.min(clusterDef.count, hub.items.length + 20);

      for (let i = 0; i < hubCount && particleIdx < TOTAL_PARTICLES; i++) {
        const isMemoryParticle = i < hub.items.length;
        const memory = isMemoryParticle ? hub.items[i] : null;

        // Spherical coordinates around cluster center
        const radius = SPHERE_RADIUS * (0.7 + Math.random() * 0.3);
        const theta = clusterDef.angle + (Math.random() - 0.5) * 0.8;
        const phi = (Math.random() - 0.5) * Math.PI * 0.6;

        const x = radius * Math.sin(phi) * Math.cos(theta);
        const y = radius * Math.cos(phi);
        const z = radius * Math.sin(phi) * Math.sin(theta);

        positions[particleIdx * 3] = x;
        positions[particleIdx * 3 + 1] = y;
        positions[particleIdx * 3 + 2] = z;

        const color = new THREE.Color(clusterDef.color);
        colors[particleIdx * 3] = color.r;
        colors[particleIdx * 3 + 1] = color.g;
        colors[particleIdx * 3 + 2] = color.b;

        sizes[particleIdx] = isMemoryParticle ? 3.5 : 2.5 + Math.random() * 1.5;
        clusterIds[particleIdx] = hubIdx;
        memoryIndices[particleIdx] = isMemoryParticle ? memoryIdx : -1;

        particleData.push({
          index: particleIdx,
          position: new THREE.Vector3(x, y, z),
          cluster: hubIdx,
          isMemory: isMemoryParticle,
          memoryId:
            memory?.target.kind === "memory"
              ? (
                  memory.target as {
                    kind: "memory";
                    memory: KnowledgeMemoryItem;
                  }
                ).memory.id
              : null,
          baseSize: sizes[particleIdx]!,
          pulsePhase: Math.random() * Math.PI * 2,
        });

        if (isMemoryParticle) memoryIdx++;
        particleIdx++;
      }
    });

    // Fill remaining with noise particles
    while (particleIdx < TOTAL_PARTICLES) {
      const radius = SPHERE_RADIUS * (0.3 + Math.random() * 0.7);
      const theta = Math.random() * Math.PI * 2;
      const phi = (Math.random() - 0.5) * Math.PI;

      const x = radius * Math.sin(phi) * Math.cos(theta);
      const y = radius * Math.cos(phi);
      const z = radius * Math.sin(phi) * Math.sin(theta);

      positions[particleIdx * 3] = x;
      positions[particleIdx * 3 + 1] = y;
      positions[particleIdx * 3 + 2] = z;

      colors[particleIdx * 3] = 0.9;
      colors[particleIdx * 3 + 1] = 0.9;
      colors[particleIdx * 3 + 2] = 0.9;

      sizes[particleIdx] = 1.5 + Math.random() * 1.0;
      clusterIds[particleIdx] = -1;
      memoryIndices[particleIdx] = -1;

      particleData.push({
        index: particleIdx,
        position: new THREE.Vector3(x, y, z),
        cluster: -1,
        isMemory: false,
        memoryId: null,
        baseSize: sizes[particleIdx]!,
        pulsePhase: Math.random() * Math.PI * 2,
      });

      particleIdx++;
    }

    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute("size", new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute(
      "clusterId",
      new THREE.BufferAttribute(clusterIds, 1),
    );
    geometry.setAttribute(
      "memoryIndex",
      new THREE.BufferAttribute(memoryIndices, 1),
    );

    particleDataRef.current = particleData;

    // Particle material
    const particleMaterial = new THREE.PointsMaterial({
      size: 1,
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      sizeAttenuation: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const particles = new THREE.Points(geometry, particleMaterial);
    particlesRef.current = particles;
    scene.add(particles);

    // Edges geometry
    const edgePositions: number[] = [];
    const edgeColors: number[] = [];

    for (let i = 0; i < TOTAL_PARTICLES; i++) {
      const pi = particleData[i]!;
      if (pi.cluster === -1) continue;

      for (let j = i + 1; j < TOTAL_PARTICLES; j++) {
        const pj = particleData[j]!;
        if (pj.cluster === -1 || pj.cluster !== pi.cluster) continue;

        const dx = pi.position.x - pj.position.x;
        const dy = pi.position.y - pj.position.y;
        const dz = pi.position.z - pj.position.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

        if (dist < EDGE_DISTANCE_THRESHOLD) {
          edgePositions.push(pi.position.x, pi.position.y, pi.position.z);
          edgePositions.push(pj.position.x, pj.position.y, pj.position.z);
          edgeColors.push(0.6, 0.6, 0.6, 0.6, 0.6, 0.6);
        }
      }
    }

    const edgeGeometry = new THREE.BufferGeometry();
    edgeGeometry.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(edgePositions, 3),
    );
    edgeGeometry.setAttribute(
      "color",
      new THREE.Float32BufferAttribute(edgeColors, 3),
    );

    const edgeMaterial = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.08,
      depthWrite: false,
    });

    const edges = new THREE.LineSegments(edgeGeometry, edgeMaterial);
    edgesRef.current = edges;
    scene.add(edges);

    // Central core glow
    const coreGeometry = new THREE.SphereGeometry(0.08, 16, 16);
    const coreMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
    });
    const core = new THREE.Mesh(coreGeometry, coreMaterial);
    scene.add(core);

    // Core ring
    const ringGeometry = new THREE.RingGeometry(0.12, 0.15, 32);
    const ringMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.15,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeometry, ringMaterial);
    scene.add(ring);

    // Animation loop
    let lastTime = performance.now();
    let yaw = 0.5;
    let pitch = 0.15;
    let isDragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let dragYaw = 0;
    let dragPitch = 0;

    function animate(time: number) {
      animationIdRef.current = requestAnimationFrame(animate);

      const dt = Math.min(0.05, (time - lastTime) / 1000);
      lastTime = time;

      if (!reducedMotion && !isDragging) {
        yaw += dt * 0.0014;
      }

      // Update camera
      const distance = 2.8;
      camera.position.x = distance * Math.sin(yaw) * Math.cos(pitch);
      camera.position.y = distance * Math.sin(pitch);
      camera.position.z = distance * Math.cos(yaw) * Math.cos(pitch);
      camera.lookAt(0, 0, 0);

      // Animate particles
      const positionsAttr = geometry.getAttribute(
        "position",
      ) as THREE.BufferAttribute;
      const sizesAttr = geometry.getAttribute("size") as THREE.BufferAttribute;

      for (let i = 0; i < TOTAL_PARTICLES; i++) {
        const pd = particleData[i]!;

        // Idle float
        if (!reducedMotion && !pipelineActiveRef.current) {
          pd.position.x += Math.sin(time * 0.0003 + pd.pulsePhase) * 0.0001;
          pd.position.y += Math.cos(time * 0.0004 + pd.pulsePhase) * 0.0001;
          pd.position.z += Math.sin(time * 0.0005 + pd.pulsePhase) * 0.0001;

          // Gentle size pulse
          const pulse = 1 + 0.15 * Math.sin(time * 0.002 + pd.pulsePhase);
          sizesAttr.setX(i, pd.baseSize * pulse);
        }

        positionsAttr.setXYZ(i, pd.position.x, pd.position.y, pd.position.z);
      }

      positionsAttr.needsUpdate = true;
      sizesAttr.needsUpdate = true;

      // Rotate core ring
      if (!reducedMotion) {
        ring.rotation.y += dt * 0.1;
        ring.rotation.x += dt * 0.05;
      }

      renderer.render(scene, camera);
    }

    animate(performance.now());

    // Interaction handlers
    function onMouseMove(event: MouseEvent) {
      const rect = renderer.domElement.getBoundingClientRect();
      const mouse = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );

      if (isDragging) {
        yaw = dragYaw + (event.clientX - dragStartX) * 0.006;
        pitch = Math.max(
          -0.8,
          Math.min(0.8, dragPitch + (event.clientY - dragStartY) * 0.004),
        );
        return;
      }

      // Raycast for hover
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(mouse, camera);
      const intersects = raycaster.intersectObject(particles);

      if (intersects.length > 0) {
        const intersect = intersects[0];
        if (!intersect || intersect.index === undefined) return;
        const idx = intersect.index;
        const pd = particleData[idx]!;
        if (pd.isMemory && pd.memoryId) {
          hoveredIndexRef.current = idx;
          renderer.domElement.style.cursor = "pointer";
          // TODO: Show tooltip with memory title
        } else {
          hoveredIndexRef.current = null;
          renderer.domElement.style.cursor = "grab";
        }
      } else {
        hoveredIndexRef.current = null;
        renderer.domElement.style.cursor = "grab";
      }
    }

    function onMouseDown(event: MouseEvent) {
      isDragging = true;
      dragStartX = event.clientX;
      dragStartY = event.clientY;
      dragYaw = yaw;
      dragPitch = pitch;
      renderer.domElement.style.cursor = "grabbing";
    }

    function onMouseUp(event: MouseEvent) {
      if (isDragging) {
        const moved =
          Math.abs(event.clientX - dragStartX) +
          Math.abs(event.clientY - dragStartY);
        isDragging = false;
        renderer.domElement.style.cursor =
          hoveredIndexRef.current !== null ? "pointer" : "grab";

        // Click on particle
        if (moved < 5 && hoveredIndexRef.current !== null) {
          const pd = particleData[hoveredIndexRef.current]!;
          if (pd.isMemory && pd.memoryId) {
            const memory = memories.find((m) => m.id === pd.memoryId);
            if (memory) onParticleClick(memory);
          }
        }
      }
    }

    function onWheel(event: WheelEvent) {
      event.preventDefault();
      camera.position.multiplyScalar(event.deltaY > 0 ? 1.1 : 0.9);
      camera.position.clampLength(1.5, 5);
    }

    renderer.domElement.addEventListener("mousemove", onMouseMove);
    renderer.domElement.addEventListener("mousedown", onMouseDown);
    window.addEventListener("mouseup", onMouseUp);
    renderer.domElement.addEventListener("wheel", onWheel, { passive: false });

    // Resize handler
    function onResize() {
      if (!containerRef.current || !rendererRef.current || !cameraRef.current)
        return;
      const w = containerRef.current.clientWidth;
      const h = containerRef.current.clientHeight;
      cameraRef.current.aspect = w / h;
      cameraRef.current.updateProjectionMatrix();
      rendererRef.current.setSize(w, h);
      setWidth(w);
      setHeight(h);
    }

    window.addEventListener("resize", onResize);

    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("mouseup", onMouseUp);
      renderer.domElement.removeEventListener("mousemove", onMouseMove);
      renderer.domElement.removeEventListener("mousedown", onMouseDown);
      renderer.domElement.removeEventListener("wheel", onWheel);
      cancelAnimationFrame(animationIdRef.current);

      geometry.dispose();
      edgeGeometry.dispose();
      particleMaterial.dispose();
      edgeMaterial.dispose();
      coreGeometry.dispose();
      coreMaterial.dispose();
      ringGeometry.dispose();
      ringMaterial.dispose();
      renderer.dispose();
      container.removeChild(renderer.domElement);
    };
  }, [
    memories,
    profile,
    rules,
    searchQuery,
    reducedMotion,
    onParticleClick,
    hubs,
  ]);

  // Pipeline animation trigger
  const runPipelineAnimation = useCallback(
    (
      vectorIndices: number[],
      lexicalIndices: number[],
      fusedIndices: number[],
      keptIndices: number[],
    ) => {
      if (reducedMotion || pipelineActiveRef.current) return;
      pipelineActiveRef.current = true;

      const particles = particlesRef.current;
      if (!particles) return;

      const geometry = particles.geometry;
      const positionsAttr = geometry.getAttribute(
        "position",
      ) as THREE.BufferAttribute;
      const sizesAttr = geometry.getAttribute("size") as THREE.BufferAttribute;
      const colorsAttr = geometry.getAttribute(
        "color",
      ) as THREE.BufferAttribute;

      const originalColors: THREE.Color[] = [];
      const originalSizes: number[] = [];

      particleDataRef.current.forEach((pd, i) => {
        originalColors[i] = new THREE.Color(
          colorsAttr.getX(i),
          colorsAttr.getY(i),
          colorsAttr.getZ(i),
        );
        originalSizes[i] = pd.baseSize;
      });

      const stages: PipelineStage[] = [
        { name: "Vector search", color: "#22c55e" },
        { name: "Lexical search", color: "#06b6d4" },
        { name: "RRF Fusion", color: "#f59e0b" },
        { name: "Similarity floor", color: "#ef4444" },
        { name: "Context pack", color: "#8b5cf6" },
      ];

      onPipelineStart(stages);

      let stageIndex = 0;

      function animateStage(
        indices: number[],
        stageColor: string,
        duration: number,
        onComplete: () => void,
      ) {
        const color = new THREE.Color(stageColor);
        const startTime = performance.now();

        function step(time: number) {
          const progress = Math.min(1, (time - startTime) / duration);
          const ease = 1 - Math.pow(1 - progress, 3);

          indices.forEach((idx) => {
            const pd = particleDataRef.current[idx];
            if (!pd) return;

            // Pulse size
            sizesAttr.setX(
              idx,
              pd.baseSize * (1 + 1.5 * Math.sin(progress * Math.PI * 4)),
            );

            // Color shift
            const orig = originalColors[idx];
            if (!orig) return;
            colorsAttr.setXYZ(
              idx,
              orig.r + (color.r - orig.r) * ease,
              orig.g + (color.g - orig.g) * ease,
              orig.b + (color.b - orig.b) * ease,
            );
          });

          sizesAttr.needsUpdate = true;
          colorsAttr.needsUpdate = true;

          if (progress < 1) {
            requestAnimationFrame(step);
          } else {
            onComplete();
          }
        }

        requestAnimationFrame(step);
      }

      function runStages() {
        if (stageIndex >= stages.length) {
          // Final: kept particles fly to center
          keptIndices.forEach((idx, i) => {
            const pd = particleDataRef.current[idx]!;
            if (!pd) return;

            const target = new THREE.Vector3(0, 0, 0);
            const start = pd.position.clone();
            const duration = 800 + i * 100;
            const startTime = performance.now();

            function fly(time: number) {
              const progress = Math.min(1, (time - startTime) / duration);
              const ease = progress * progress * (3 - 2 * progress);

              pd.position.lerpVectors(start, target, ease);
              positionsAttr.setXYZ(
                idx,
                pd.position.x,
                pd.position.y,
                pd.position.z,
              );
              sizesAttr.setX(
                idx,
                pd.baseSize * (1.5 + 0.5 * Math.sin(progress * Math.PI * 6)),
              );
              positionsAttr.needsUpdate = true;
              sizesAttr.needsUpdate = true;

              if (progress < 1) {
                requestAnimationFrame(fly);
              } else if (i === keptIndices.length - 1) {
                // Restore all particles
                setTimeout(() => {
                  particleDataRef.current.forEach((pd, i) => {
                    const origSize = originalSizes[i];
                    const origColor = originalColors[i];
                    if (!origSize || !origColor) return;
                    pd.position.set(
                      positionsAttr.getX(i),
                      positionsAttr.getY(i),
                      positionsAttr.getZ(i),
                    );
                    sizesAttr.setX(i, origSize);
                    colorsAttr.setXYZ(i, origColor.r, origColor.g, origColor.b);
                  });
                  positionsAttr.needsUpdate = true;
                  sizesAttr.needsUpdate = true;
                  colorsAttr.needsUpdate = true;
                  pipelineActiveRef.current = false;
                  onPipelineComplete(keptIndices);
                }, 500);
              }
            }

            requestAnimationFrame(fly);
          });
          return;
        }

        const stage = stages[stageIndex];
        if (!stage) return;
        let indices: number[] = [];

        switch (stageIndex) {
          case 0:
            indices = vectorIndices;
            break;
          case 1:
            indices = lexicalIndices;
            break;
          case 2:
            indices = fusedIndices;
            break;
          case 3:
            indices = fusedIndices.filter((i) => !keptIndices.includes(i));
            break;
          case 4:
            indices = keptIndices;
            break;
        }

        onPipelineProgress(stageIndex, indices);

        animateStage(indices, stage.color, 600, () => {
          stageIndex++;
          runStages();
        });
      }

      runStages();
    },
    [reducedMotion, onPipelineStart, onPipelineProgress, onPipelineComplete],
  );

  // Expose pipeline trigger via window for retrieval-studio to call
  useEffect(() => {
    (
      window as Window & {
        __NEURAL_SPHERE__?: { runPipeline: typeof runPipelineAnimation };
      }
    ).__NEURAL_SPHERE__ = {
      runPipeline: runPipelineAnimation,
    };
    return () => {
      delete (window as Window & { __NEURAL_SPHERE__?: unknown })
        .__NEURAL_SPHERE__;
    };
  }, [runPipelineAnimation]);

  return (
    <div
      ref={containerRef}
      className="size-full min-h-[500px] rounded-xl border border-line/60 bg-bg/40 backdrop-blur-sm"
      style={{ touchAction: "none" }}
      role="img"
      aria-label="JARVIS neural knowledge sphere — drag to rotate, click a particle to inspect"
    />
  );
}

interface ParticleData {
  index: number;
  position: THREE.Vector3;
  cluster: number;
  isMemory: boolean;
  memoryId: string | null;
  baseSize: number;
  pulsePhase: number;
}
