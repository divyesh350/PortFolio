import * as THREE from "three";

import { cssVarToHex } from "@/lib/design-colors";

interface ProceduralBustResult {
  rig: THREE.Group;
  bust: THREE.Group;
  look: THREE.Group;
  eyeM: THREE.MeshBasicMaterial;
  arcM: THREE.MeshBasicMaterial;
  eyeL: THREE.PointLight;
  arcL: THREE.PointLight;
  r1: THREE.Mesh;
  r2: THREE.Mesh;
}

function mesh(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  position: [number, number, number] = [0, 0, 0],
  scale: [number, number, number] = [1, 1, 1],
  rotation: [number, number, number] = [0, 0, 0],
): THREE.Mesh {
  const object = new THREE.Mesh(geometry, material);
  object.position.set(...position);
  object.scale.set(...scale);
  object.rotation.set(...rotation);
  return object;
}

function ring(
  radius: number,
  color: number,
  rotationX: number,
  rotationZ: number,
  rig: THREE.Group,
): THREE.Mesh {
  const torus = mesh(
    new THREE.TorusGeometry(radius, 0.01, 8, 160),
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.5,
    }),
  );
  torus.rotation.set(rotationX, 0, rotationZ);
  torus.position.y = 0.8;
  rig.add(torus);
  return torus;
}

export function createProceduralBust(): ProceduralBustResult {
  const red = new THREE.MeshStandardMaterial({
    color: cssVarToHex("--color-iron-shell"),
    metalness: 0.85,
    roughness: 0.28,
  });
  const gold = new THREE.MeshStandardMaterial({
    color: cssVarToHex("--color-iron-trim"),
    metalness: 1,
    roughness: 0.22,
  });
  const dark = new THREE.MeshStandardMaterial({
    color: cssVarToHex("--color-iron-shadow"),
    metalness: 0.8,
    roughness: 0.45,
  });
  const eyeM = new THREE.MeshBasicMaterial({
    color: cssVarToHex("--color-iron-eye"),
    transparent: true,
    opacity: 0,
  });
  const arcM = new THREE.MeshBasicMaterial({
    color: cssVarToHex("--color-arc"),
    transparent: true,
    opacity: 0,
  });

  const sphere = new THREE.SphereGeometry(1, 48, 32);
  const rig = new THREE.Group();
  const bust = new THREE.Group();
  const head = new THREE.Group();

  head.add(mesh(sphere, red, [0, 0, 0], [0.92, 1.08, 1]));
  head.add(mesh(sphere, gold, [0, -0.08, 0.38], [0.8, 1, 0.8]));
  head.add(
    mesh(
      new THREE.CylinderGeometry(0.5, 0.3, 0.6, 24),
      gold,
      [0, -0.85, 0.32],
      [1, 1, 0.9],
    ),
  );

  [-1, 1].forEach((side) => {
    head.add(
      mesh(
        new THREE.CylinderGeometry(0.24, 0.24, 0.14, 24),
        gold,
        [side * 0.93, -0.05, 0],
        [1, 1, 1],
        [0, 0, Math.PI / 2],
      ),
    );
    head.add(
      mesh(
        new THREE.BoxGeometry(0.38, 0.075, 0.05),
        eyeM,
        [side * 0.28, 0.12, 1.1],
        [1, 1, 1],
        [0, side * 0.3, side * 0.2],
      ),
    );
  });

  [-0.5, -0.6].forEach((y) => {
    head.add(
      mesh(new THREE.BoxGeometry(0.34, 0.018, 0.03), dark, [0, y, 1.085]),
    );
  });

  const eyeL = new THREE.PointLight(cssVarToHex("--color-arc"), 0, 6, 0);
  eyeL.position.set(0, 0.15, 1.7);
  head.add(eyeL);

  bust.add(head);
  bust.add(
    mesh(new THREE.CylinderGeometry(0.5, 0.62, 0.6, 24), dark, [0, -1.35, 0]),
  );
  bust.add(mesh(sphere, red, [0, -2.3, -0.05], [1.9, 0.75, 0.95]));
  bust.add(mesh(sphere, gold, [0, -2.15, 0.02], [0.9, 0.55, 0.97]));
  bust.add(
    mesh(new THREE.TorusGeometry(0.27, 0.045, 16, 48), arcM, [0, -2.05, 0.985]),
  );
  bust.add(mesh(new THREE.CircleGeometry(0.2, 32), arcM, [0, -2.05, 0.98]));

  const arcL = new THREE.PointLight(cssVarToHex("--color-arc"), 0, 5, 0);
  arcL.position.set(0, -2.05, 1.7);
  bust.add(arcL);
  bust.position.y = 0.8;

  rig.add(bust);

  const r1 = ring(2.5, cssVarToHex("--color-gold"), 1.2, 0.2, rig);
  const r2 = ring(3.1, cssVarToHex("--color-arc"), 1.75, -0.35, rig);

  return {
    rig,
    bust,
    look: head,
    eyeM,
    arcM,
    eyeL,
    arcL,
    r1,
    r2,
  };
}
