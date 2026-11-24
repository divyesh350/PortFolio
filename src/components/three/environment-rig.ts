import * as THREE from "three";

import { cssVarToHex } from "@/lib/design-colors";

interface EnvironmentResult {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  rimR: THREE.PointLight;
  rimC: THREE.PointLight;
  points: THREE.Points;
  pmrem: THREE.PMREMGenerator;
}

interface EnvironmentOptions {
  particleCount?: number;
}

export function createEnvironment(
  renderer: THREE.WebGLRenderer,
  options: EnvironmentOptions = {},
): EnvironmentResult {
  const particleCount = options.particleCount ?? 240;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
  camera.position.set(0, 0, 9.5);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(cssVarToHex("--color-scene-studio"));

  const cards: Array<[string, number, number, [number, number, number]]> = [
    ["--color-light-warm", 8, 4, [4, 6, 6]],
    ["--color-light-rim-hot", 3, 10, [-8, 0, 2]],
    ["--color-arc", 3, 8, [8, -1, -3]],
    ["--color-on-difference", 10, 2, [0, -6, 5]],
  ];

  cards.forEach(([colorVar, width, height, position]) => {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(cssVarToHex(colorVar)).multiplyScalar(5),
        side: THREE.DoubleSide,
      }),
    );
    mesh.position.set(position[0], position[1], position[2]);
    mesh.lookAt(0, 0, 0);
    envScene.add(mesh);
  });

  scene.environment = pmrem.fromScene(envScene, 0.04).texture;
  scene.add(new THREE.AmbientLight(cssVarToHex("--color-light-ambient"), 0.5));

  const key = new THREE.DirectionalLight(cssVarToHex("--color-light-key"), 1.3);
  key.position.set(3, 4, 6);
  scene.add(key);

  const rimR = new THREE.PointLight(cssVarToHex("--color-rim-red"), 2.2, 22, 0);
  rimR.position.set(-5, 1, -2);
  scene.add(rimR);

  const rimC = new THREE.PointLight(cssVarToHex("--color-arc"), 1.6, 22, 0);
  rimC.position.set(5, -1, -2);
  scene.add(rimC);

  const positions = new Float32Array(particleCount * 3);

  for (let index = 0; index < particleCount; index += 1) {
    const angle = Math.random() * Math.PI * 2;
    const theta = Math.acos(2 * Math.random() - 1);
    const distance = 3.2 + Math.random() * 3.4;
    positions[index * 3] = distance * Math.sin(theta) * Math.cos(angle) * 1.4;
    positions[index * 3 + 1] =
      distance * Math.sin(theta) * Math.sin(angle) * 1.2;
    positions[index * 3 + 2] = distance * Math.cos(theta);
  }

  const particleGeometry = new THREE.BufferGeometry();
  particleGeometry.setAttribute(
    "position",
    new THREE.BufferAttribute(positions, 3),
  );

  const points = new THREE.Points(
    particleGeometry,
    new THREE.PointsMaterial({
      color: cssVarToHex("--color-particle"),
      size: 0.035,
      transparent: true,
      opacity: 0.7,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  scene.add(points);

  return { scene, camera, rimR, rimC, points, pmrem };
}
