import type { ScenePose } from "@/types/three";

export interface ThreeSceneBridge {
  state: ScenePose & { flash: number };
  t0: number;
  resetClock: () => void;
  triggerRepulsorFlash: () => void;
  setPose: (pose: Partial<ScenePose>) => void;
}

export function createThreeBridge(): ThreeSceneBridge {
  const bridge: ThreeSceneBridge = {
    state: { x: 0, y: 0, s: 1, ry: 0, op: 1, g: 1, flash: 0 },
    t0: performance.now(),
    resetClock() {
      this.t0 = performance.now();
    },
    triggerRepulsorFlash() {
      this.state.flash = 3;
    },
    setPose(pose) {
      Object.assign(this.state, pose);
    },
  };

  return bridge;
}

let bridgeInstance: ThreeSceneBridge | null = null;

export function getThreeBridge(): ThreeSceneBridge {
  if (!bridgeInstance) {
    bridgeInstance = createThreeBridge();
  }

  return bridgeInstance;
}
