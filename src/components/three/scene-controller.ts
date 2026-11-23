import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

import { createEnvironment } from "@/components/three/environment-rig";
import { createProceduralBust } from "@/components/three/procedural-bust";
import type { ThreeSceneBridge } from "@/components/three/three-bridge";
import { prefersReducedMotion } from "@/lib/reduced-motion";

interface SceneControllerOptions {
  container: HTMLElement;
  bridge: ThreeSceneBridge;
}

export interface SceneController {
  dispose: () => void;
}

export function createSceneController({
  container,
  bridge,
}: SceneControllerOptions): SceneController | null {
  let renderer: THREE.WebGLRenderer;

  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  } catch {
    return null;
  }

  const coarsePointer =
    typeof window !== "undefined" &&
    window.matchMedia("(pointer: coarse)").matches;
  const mobileViewport =
    typeof window !== "undefined" && window.innerWidth < 768;
  const isMobile = coarsePointer || mobileViewport;

  renderer.setPixelRatio(
    Math.min(window.devicePixelRatio, isMobile ? 1.5 : 2),
  );
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.95;
  container.appendChild(renderer.domElement);

  const {
    scene,
    camera,
    rimR,
    points,
    pmrem,
  } = createEnvironment(renderer, { particleCount: isMobile ? 120 : 240 });

  const procedural = createProceduralBust();
  const { rig, bust, eyeM, arcM, eyeL, arcL, r1, r2 } = procedural;
  let look = procedural.look;
  let lookFactor = 1;

  scene.add(rig);

  const arcMaterials: THREE.MeshStandardMaterial[] = [];
  let disposed = false;
  let visible = true;
  let mx = 0;
  let my = 0;
  let tx = 0;
  let ty = 0;
  let animationId = 0;

  const reducedMotion = prefersReducedMotion();

  const trackPointer =
    typeof window !== "undefined" &&
    !window.matchMedia("(pointer: coarse)").matches;

  function onPointerMove(event: PointerEvent) {
    if (!trackPointer) {
      return;
    }
    mx = (event.clientX / window.innerWidth) * 2 - 1;
    my = (event.clientY / window.innerHeight) * 2 - 1;
  }

  function onVisibilityChange() {
    visible = !document.hidden;
  }

  let lastWidth = window.innerWidth;
  let lastHeight = window.innerHeight;

  function resize() {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const heightDelta = Math.abs(height - lastHeight);
    const widthUnchanged = width === lastWidth;

    if (isMobile && widthUnchanged && heightDelta > 0 && heightDelta <= 120) {
      return;
    }

    lastWidth = width;
    lastHeight = height;

    renderer.setPixelRatio(
      Math.min(window.devicePixelRatio, width < 768 ? 1.5 : 2),
    );
    renderer.setSize(width, height);
    camera.aspect = width / height;
    camera.position.z = width / height < 0.9 ? 13 : 9.5;
    camera.updateProjectionMatrix();
  }

  function loadModel() {
    const loader = new GLTFLoader();
    loader.load(
      "/models/iron-man-mark-85.glb",
      (gltf) => {
        const model = gltf.scene;
        const scale = 7.4;
        const wrapper = new THREE.Group();
        model.scale.setScalar(scale);
        model.position.set(0, 0.8 - 1.68 * scale, 0);

        model.traverse((object) => {
          if (object instanceof THREE.Mesh && object.material) {
            const materials = Array.isArray(object.material)
              ? object.material
              : [object.material];

            materials.forEach((material) => {
              if (
                material instanceof THREE.MeshStandardMaterial &&
                material.emissive &&
                material.emissive.getHex() > 0
              ) {
                arcMaterials.push(material);
                material.envMapIntensity = 0.8;
              }
            });
          }
        });

        wrapper.add(model);
        eyeL.position.set(0, 0.85, 2.6);
        arcL.position.set(0, -1.6, 2.6);
        wrapper.add(eyeL);
        wrapper.add(arcL);
        rig.add(wrapper);
        bust.visible = false;
        r1.visible = false;
        r2.visible = false;
        look = wrapper;
        lookFactor = 0.55;
      },
      undefined,
      () => {
        /* keep procedural bust on failure */
      },
    );
  }

  function loop() {
    animationId = window.requestAnimationFrame(loop);
    if (!visible || disposed) {
      return;
    }

    const motion = reducedMotion ? 0 : 1;
    const desktop = window.innerWidth >= 768 ? 1 : 0;
    const elapsed = (performance.now() - bridge.t0) / 1000;
    const scrollY = window.scrollY;
    const scrollFactor = scrollY / window.innerHeight;

    tx += (mx - tx) * 0.06;
    ty += (my - ty) * 0.06;

    const state = bridge.state;
    if (state.flash > 0) {
      state.flash = Math.max(0, state.flash - 0.04);
    }

    rig.position.set(state.x, state.y, 0);
    rig.scale.setScalar(state.s * (desktop ? 1 : 0.92));
    rig.rotation.y = state.ry + scrollFactor * 0.25 * motion * desktop;

    look.rotation.y = tx * 0.55 * lookFactor * (trackPointer ? 1 : 0);
    look.rotation.x = ty * 0.28 * lookFactor * (trackPointer ? 1 : 0);

    const bob = Math.sin(elapsed * 1.2) * 0.05 * motion;
    bust.position.y = 0.8 + bob;
    if (look !== procedural.look) {
      look.position.y = bob;
    }

    const glowOn = Math.max(0, Math.min(1, (elapsed - 0.8) / 1.6));
    const glow = state.g * glowOn + state.flash;

    eyeM.opacity = Math.min(1, glow) * (0.92 + 0.08 * Math.sin(elapsed * 3));
    eyeL.intensity = glow * 1.8;
    arcM.opacity = Math.min(1, glow);
    arcL.intensity = glow * (1.5 + 0.5 * Math.sin(elapsed * 2.2));
    rimR.intensity = 1.2 + state.g;

    arcMaterials.forEach((material) => {
      material.emissiveIntensity = Math.min(1.3, glow * 0.8);
    });

    r1.rotation.z += 0.003 * motion;
    r2.rotation.z -= 0.004 * motion;
    points.rotation.y += 0.0006 * motion;
    points.position.y = scrollY * 0.0016;

    renderer.domElement.style.opacity = String(state.op * (desktop ? 1 : 0.7));
    renderer.render(scene, camera);
  }

  resize();
  loadModel();
  loop();

  if (trackPointer) {
    window.addEventListener("pointermove", onPointerMove);
  }
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("resize", resize);

  return {
    dispose() {
      disposed = true;
      window.cancelAnimationFrame(animationId);
      if (trackPointer) {
        window.removeEventListener("pointermove", onPointerMove);
      }
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("resize", resize);

      renderer.dispose();
      pmrem.dispose();
      container.removeChild(renderer.domElement);

      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          const materials = Array.isArray(object.material)
            ? object.material
            : [object.material];
          materials.forEach((material) => material.dispose());
        }
      });
    },
  };
}