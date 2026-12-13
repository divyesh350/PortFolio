/**
 * @file particle-globe.tsx
 * @description Client-only Brain corner Three.js viewer loading /models/particles-globe.gltf.
 *              Reads the GLTF for its camera and directional light, hides the exported
 *              extruded text mesh ("Move your mouse."), and builds the shared particle
 *              point-cloud sphere inside the empty "Particles" transform node.
 *
 * @responsibilities
 * - Load /models/particles-globe.gltf once via GLTFLoader (mounted only on /admin/brain).
 * - Hide any exported mesh ("Text") so the hover hint never renders.
 * - Attach createParticleSphereField() inside the empty "Particles" node.
 * - Apply slow idle spin and pointer-nudge interaction on canvas hover.
 *
 * @dependencies
 * - three & three/examples/jsm/loaders/GLTFLoader.js
 * - src/components/admin/brain/particle-sphere.ts
 * - src/lib/reduced-motion.ts
 *
 * @usedBy
 * - src/components/admin/brain/brain-dashboard.tsx (via next/dynamic ssr: false)
 *
 * @author Divyesh
 * @created 2026-11-25
 */

"use client";

import { memo, useEffect, useRef, type MutableRefObject } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { useAssistantName } from "@/context/assistant-name-context";
import { createParticleSphereField } from "./particle-sphere";
import { prefersReducedMotion } from "@/lib/reduced-motion";

export type GlobeVisualState =
  "idle" | "listening" | "thinking" | "speaking" | "alert";

interface ParticleGlobeProps {
  className?: string;
  /** Cap renderer pixel ratio (default 2 keeps /admin/brain unchanged). */
  maxDpr?: number;
  /** Override particle count (default 3200). */
  particleCount?: number;
  /** Centered square framing: ignores GLTF camera, camera at (0,0,3.2). */
  fitSquare?: boolean;
  /** Pause rAF when tab hidden or canvas scrolled out of view. */
  pauseWhenHidden?: boolean;
  /** Ref bridge so visual state changes never re-render or remount WebGL. */
  stateRef?: MutableRefObject<GlobeVisualState>;
}

function ParticleGlobeImpl({
  className,
  maxDpr = 2,
  particleCount = 3200,
  fitSquare = false,
  pauseWhenHidden = false,
  stateRef,
}: ParticleGlobeProps) {
  const { assistantName } = useAssistantName();
  const containerRef = useRef<HTMLDivElement>(null);
  const pointerRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      return;
    }

    const width = container.clientWidth || 220;
    const height = container.clientHeight || 220;

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    let activeCamera: THREE.Camera = new THREE.PerspectiveCamera(
      36,
      width / height,
      0.1,
      1000,
    );
    activeCamera.position.set(0, 0, fitSquare ? 3.2 : 5);

    const sphereField = createParticleSphereField({
      count: particleCount,
      radius: 195,
      basePointSize: 4.5,
      arcRatio: 0.76,
    });

    let disposed = false;
    let rafId = 0;
    const reducedMotion = prefersReducedMotion();
    const timer = new THREE.Timer();
    timer.connect(document);

    const loader = new GLTFLoader();
    if (fitSquare) {
      // Centered, fully framed sphere: radius 195 * scale ~= 0.85 world units.
      sphereField.points.scale.setScalar(0.85 / 195);
      scene.add(sphereField.points);
    } else
      loader.load(
        "/models/particles-globe.gltf",
        (gltf) => {
          if (disposed) return;

          // Hide the exported "Move your mouse." text mesh while keeping lights & transform hierarchy
          gltf.scene.traverse((obj) => {
            if (obj instanceof THREE.Mesh) {
              obj.visible = false;
            }
          });

          const particlesNode = gltf.scene.getObjectByName("Particles");
          if (particlesNode) {
            particlesNode.add(sphereField.points);
          } else {
            // Fallback if node missing: scale sphere to world coordinates
            sphereField.points.scale.setScalar(0.01);
            gltf.scene.add(sphereField.points);
          }

          scene.add(gltf.scene);
          gltf.scene.updateMatrixWorld(true);

          // Reuse the GLTF's exported camera if available, framed onto Particles
          const gltfCam = gltf.cameras?.[0];
          if (gltfCam) {
            const targetWorld = new THREE.Vector3();
            if (particlesNode) {
              particlesNode.getWorldPosition(targetWorld);
            }
            if (gltfCam instanceof THREE.OrthographicCamera) {
              const aspect =
                (container.clientWidth || width) /
                Math.max(1, container.clientHeight || height);
              const yMag = Math.abs(gltfCam.top || 3.19);
              gltfCam.left = -yMag * aspect;
              gltfCam.right = yMag * aspect;
              gltfCam.top = yMag;
              gltfCam.bottom = -yMag;
              gltfCam.lookAt(targetWorld);
              gltfCam.updateProjectionMatrix();
            } else if (gltfCam instanceof THREE.PerspectiveCamera) {
              gltfCam.aspect =
                (container.clientWidth || width) /
                Math.max(1, container.clientHeight || height);
              gltfCam.lookAt(targetWorld);
              gltfCam.updateProjectionMatrix();
            }
            activeCamera = gltfCam;
          }
        },
        undefined,
        () => {
          if (disposed) return;
          // Fallback if GLTF fails to fetch: render the generated point sphere directly
          const fallbackField = new THREE.Group();
          sphereField.points.scale.setScalar(0.01);
          fallbackField.add(sphereField.points);
          scene.add(fallbackField);
        },
      );

    const handleResize = () => {
      if (!container || disposed) return;
      const w = container.clientWidth || width;
      const h = container.clientHeight || height;
      renderer.setSize(w, h);
      if (activeCamera instanceof THREE.OrthographicCamera) {
        const yMag = Math.abs(activeCamera.top || 3.19);
        const aspect = w / Math.max(1, h);
        activeCamera.left = -yMag * aspect;
        activeCamera.right = yMag * aspect;
        activeCamera.updateProjectionMatrix();
      } else if (activeCamera instanceof THREE.PerspectiveCamera) {
        activeCamera.aspect = w / Math.max(1, h);
        activeCamera.updateProjectionMatrix();
      }
    };

    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);

    let paused = false;
    const startLoop = () => {
      if (!disposed && !paused && rafId === 0) {
        rafId = requestAnimationFrame(animate);
      }
    };
    const stopLoop = () => {
      cancelAnimationFrame(rafId);
      rafId = 0;
    };
    let onScreen = true;
    const syncPause = () => {
      paused = pauseWhenHidden && (document.hidden || !onScreen);
      if (paused) stopLoop();
      else startLoop();
    };
    const intersection = pauseWhenHidden
      ? new IntersectionObserver((entries) => {
          onScreen = entries[0]?.isIntersecting ?? true;
          syncPause();
        })
      : null;
    intersection?.observe(container);
    if (pauseWhenHidden)
      document.addEventListener("visibilitychange", syncPause);

    const animate = (time: number) => {
      if (disposed || paused) {
        rafId = 0;
        return;
      }
      rafId = requestAnimationFrame(animate);
      timer.update(time);
      const elapsed = timer.getElapsed();
      sphereField.update(elapsed, {
        amplitude:
          stateRef?.current === "thinking" || stateRef?.current === "speaking"
            ? 0.22
            : 0.14,
        pointerX: pointerRef.current.x,
        pointerY: pointerRef.current.y,
        reducedMotion,
      });
      renderer.render(scene, activeCamera);
    };
    rafId = requestAnimationFrame(animate);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      intersection?.disconnect();
      document.removeEventListener("visibilitychange", syncPause);
      timer.dispose();
      resizeObserver.disconnect();
      sphereField.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- WebGL mounts once per prop set
  }, [maxDpr, particleCount, fitSquare, pauseWhenHidden]);

  return (
    <div
      ref={containerRef}
      aria-label={`${assistantName} particle knowledge globe`}
      onPointerMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        pointerRef.current = {
          x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
          y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1,
        };
      }}
      onPointerLeave={() => {
        pointerRef.current = { x: 0, y: 0 };
      }}
      className={className}
    />
  );
}

export const ParticleGlobe = memo(ParticleGlobeImpl);
